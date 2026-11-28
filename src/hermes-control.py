"""Studio bridge for Hermes' canonical gateway-backed CLI.

Keep the CLI's launch policy, stream format and receipt handling. Use the same
transport and stored session ID for control. Never invoke the global process.stop.
"""
import argparse
import asyncio
import contextlib
import os
import signal
import sqlite3
import sys
from pathlib import Path

stop_requested = False


def request_stop(_signal, _frame):
    global stop_requested
    stop_requested = True


signal.signal(signal.SIGUSR1, request_stop)
checkout = os.getenv("STUDIO_HERMES_BRIDGE_ROOT")
if not checkout:
    checkout = sys.argv.pop(1)
    os.environ["STUDIO_HERMES_BRIDGE_ROOT"] = checkout
sys.path.insert(0, checkout)
sys.dont_write_bytecode = True

from hermes_cli import gateway_chat, gateway_chat_view
from hermes_cli.gateway_client import GatewayClientError, connect_gateway
from hermes_cli.gateway_runtime import attachable, discover_gateway_endpoint, gateway_profile_home
from websockets.exceptions import WebSocketException
from hermes_constants import get_hermes_home


class StudioView(gateway_chat_view.GatewayChatView):
    def emit(self, type_, **fields):
        self.emitter._emit({"type": type_, **fields})

    async def submit(self, text):
        if stop_requested:
            return None
        self.emit("admitting")
        receipt = await super().submit(text)
        if admission := (receipt or {}).get("admission_id"):
            self.emit("admission", admission_id=admission)
        return receipt

    def _dispatch_event(self, kind, admission, payload):
        if kind == "message.start":
            self.emit("activity", activity="running")
        elif kind in {"approval.request", "clarify.request"}:
            self.emit("activity", activity="attention")
        super()._dispatch_event(kind, admission, payload)

    def _finite_block(self, admission):
        if stop_requested and self.prompts:
            return None  # allow the control loop to resolve the blocked turn
        return super()._finite_block(admission)

    def session_metrics(self):
        # Remote gateways may not have a local transcript; these metrics are optional.
        if self.remote:
            return {}
        try:
            with contextlib.closing(sqlite3.connect(
                (get_hermes_home() / "state.db").as_uri() + "?mode=ro", uri=True, timeout=0.2
            )) as db:
                row = db.execute(
                    """SELECT api_call_count, input_tokens, output_tokens, cache_read_tokens,
                              actual_cost_usd, model FROM sessions WHERE id = ?""",
                    (self.session_id,),
                ).fetchone()
            if row is None:
                return {}
            calls, tokens_in, tokens_out, cache, cost, model = row
            return {"calls": calls, "input": tokens_in, "output": tokens_out,
                    "cache_read": cache, "cost": cost, "model": model}
        except (sqlite3.Error, OSError, ValueError):
            return {}

    async def monitor(self):
        interrupted = False
        last_ping = 0
        while True:
            if stop_requested and self.finite_admission and not interrupted:
                reply = await self.client.rpc("session.interrupt", session_id=self.session_id,
                                              execution_generation=self.generation, _timeout=5)
                interrupted = self.interrupt_received(reply)
                if interrupted:
                    self.emit("interrupt_ack")
            now = asyncio.get_running_loop().time()
            if now - last_ping >= 5:
                pong = await self.client.websocket.ping()
                await asyncio.wait_for(pong, 5)
                self.emit("heartbeat", metrics=self.session_metrics())
                last_ping = now
            await asyncio.sleep(0.25)

    async def drain_tools(self):
        """Only after the turn settles. Stop only background tools owned by this session."""
        attempts = 0
        while attempts < 10:
            reply = await self.client.rpc("process.list", session_id=self.session_id, _timeout=5)
            rows = reply["processes"]
            active = [row for row in rows if row.get("status") not in {"exited", "completed"}]
            if not active:
                return True
            if not stop_requested:
                self.emit("activity", activity="background_tools")
                await asyncio.sleep(1)
                continue
            attempts += 1
            for row in active:
                reply = await self.client.rpc("process.kill", session_id=self.session_id,
                                              process_id=row["session_id"], _timeout=5)
                if reply.get("status") not in {"killed", "already_exited"}:
                    return False
            await asyncio.sleep(0.5)
        return False

    async def receipt(self):
        return await self.client.rpc("prompt.receipt", session_id=self.session_id,
                                     admission_id=self.finite_admission, include_result=True, _timeout=5)

    def interrupt_received(self, reply):
        return (reply.get("ref") or {}).get("session_id") == self.session_id or reply.get("status") == "interrupted"

    @staticmethod
    def outcome(receipt):
        value = receipt.get("outcome")
        return "cancelled" if value == "interrupted" else value

    @classmethod
    def terminal(cls, receipt):
        return receipt.get("status") == "terminal" and cls.outcome(receipt) in {"completed", "cancelled", "failed"}

    async def confirm(self, receipt):
        confirmed = self.terminal(receipt) and await self.drain_tools()
        metrics = self.session_metrics()
        result = receipt.get("result") or {}
        if isinstance(result, dict):
            for field, key in (("api_calls", "calls"), ("input_tokens", "input"),
                               ("output_tokens", "output"), ("cache_read_tokens", "cache_read")):
                if isinstance(result.get(field), int) and not metrics.get(key):
                    metrics[key] = result[field]
        self.emit("settled", outcome=self.outcome(receipt), confirmed=confirmed, metrics=metrics)
        return confirmed

    async def recover_receipt(self, received_result):
        # Reconnect as an observer of the prior admission. session.resume can
        # rehydrate interrupted work, so recovery uses the receipt RPC only.
        self.emit("activity", activity="unconfirmed")
        for _ in range(10):
            try:
                endpoint = None
                if not self.remote:
                    discovery = await asyncio.to_thread(discover_gateway_endpoint, gateway_profile_home(get_hermes_home()))
                    if not attachable(discovery):
                        await asyncio.sleep(2)
                        continue
                    endpoint = discovery.endpoint
                async with connect_gateway(endpoint=endpoint) as client:
                    self.client = client
                    self.emit("heartbeat", metrics=self.session_metrics())
                    receipt = await self.receipt()
                    if not self.terminal(receipt) and stop_requested and receipt.get("status") in {"started", "queued"}:
                        reply = await client.rpc("session.interrupt", session_id=self.session_id,
                                                 execution_generation=receipt.get("execution_generation"), _timeout=5)
                        if self.interrupt_received(reply):
                            self.emit("interrupt_ack")
                    if self.terminal(receipt) and await self.confirm(receipt):
                        result = receipt.get("result") or {}
                        outcome = self.outcome(receipt)
                        from hermes_cli.turn_exit import turn_exit_code
                        result = {**result, "interrupted": outcome == "cancelled",
                                  "failed": outcome == "failed" or result.get("failed", False)}
                        code = turn_exit_code(result, kanban_worker=False)
                        if not received_result:
                            self.emitter.emit_result(result, session_id=self.session_id, exit_code=code)
                        return code
            except (GatewayClientError, OSError, TimeoutError, WebSocketException, KeyError, TypeError):
                pass
            await asyncio.sleep(2)
        return 1

    async def run(self, query=None, *, oneshot=False):
        self.emit("session", session_id=self.session_id, model=self.model, metrics=self.session_metrics())
        if stop_requested:
            self.emit("settled", outcome="cancelled", confirmed=True)
            return 130
        monitor = asyncio.create_task(self.monitor())
        code = None
        try:
            code = await super().run(query, oneshot=oneshot)
            if not self.finite_admission:
                if stop_requested and code == 0:
                    self.emit("settled", outcome="cancelled", confirmed=True)
                    return 130
                return code
            if await self.confirm(await self.receipt()):
                return code
        except (GatewayClientError, OSError, TimeoutError, WebSocketException, KeyError, TypeError):
            if not self.finite_admission:
                raise
        finally:
            monitor.cancel()
            with contextlib.suppress(asyncio.CancelledError, GatewayClientError, OSError, TimeoutError, WebSocketException):
                await monitor
        return await self.recover_receipt(code is not None)


async def inspect_admission(args):
    from hermes_cli.stream_json import StreamJsonEmitter

    endpoint = None
    if not StudioView.remote:
        discovery = await asyncio.to_thread(discover_gateway_endpoint, gateway_profile_home(get_hermes_home()))
        if not attachable(discovery):
            return 1
        endpoint = discovery.endpoint
    async with connect_gateway(endpoint=endpoint) as client:
        view = StudioView(client, {"stored_session_id": args.inspect_session}, emitter=StreamJsonEmitter())
        view.finite_admission = args.admission
        receipt = await view.receipt()
        if args.stop and receipt.get("status") in {"started", "queued"}:
            reply = await client.rpc("session.interrupt", session_id=view.session_id,
                                     execution_generation=receipt.get("execution_generation"), _timeout=5)
            if view.interrupt_received(reply):
                view.emit("interrupt_ack")
            for _ in range(12):
                await asyncio.sleep(0.5)
                receipt = await view.receipt()
                if view.terminal(receipt):
                    break
        confirmed = await view.confirm(receipt)
        return 0 if confirmed else 1


def main():
    StudioView.remote = bool(os.getenv("HERMES_TUI_GATEWAY_URL"))
    gateway_chat_view.GatewayChatView = StudioView
    parser = argparse.ArgumentParser()
    if "--inspect-session" in sys.argv:
        parser.add_argument("--inspect-session", required=True)
        parser.add_argument("--admission", required=True)
        parser.add_argument("--stop", action="store_true")
        args = parser.parse_args()
        global stop_requested
        stop_requested = args.stop
        try:
            return asyncio.run(inspect_admission(args))
        except (GatewayClientError, OSError, TimeoutError, WebSocketException, KeyError, TypeError):
            return 1
    parser.add_argument("--query-file", required=True)
    parser.add_argument("--model", required=True)
    parser.add_argument("--provider", required=True)
    parser.add_argument("--base-url")
    parser.add_argument("--reasoning", required=True)
    parser.add_argument("--toolsets", required=True)
    parser.add_argument("--in", dest="in_dir", required=True)
    parser.add_argument("--resume")
    args = parser.parse_args()
    args.source = "tool"
    args.oneshot = True
    args.quiet = True
    args.output_format = "stream-json"
    return gateway_chat.launch_from_args(args)


if __name__ == "__main__":
    sys.exit(main())
