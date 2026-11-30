import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

SCRIPT = Path(__file__).resolve().parents[1] / "scripts/studio-migrate.py"


class MigrationTest(unittest.TestCase):
    def setUp(self):
        root = TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.root = Path(root.name).resolve()
        self.data = self.root / "source" / "data"
        self.data.mkdir(parents=True)
        self.repo = self.root / "source" / "repo"
        self.repo.mkdir()
        self.run = self.data / "worktrees" / "run"
        self.run.parent.mkdir()
        self.bundle = self.root / "bundle"
        self.restored = self.root / "restored"
        self.git(self.repo, "init", "-q")
        self.git(self.repo, "config", "user.email", "test@example.test")
        self.git(self.repo, "config", "user.name", "Test User")
        (self.repo / "source.txt").write_text("source\n")
        self.git(self.repo, "add", "source.txt")
        self.git(self.repo, "commit", "-qm", "base")
        self.git(self.repo, "worktree", "add", "-qb", "development", str(self.run))
        (self.run / "source.txt").write_text("staged\n")
        self.git(self.run, "add", "source.txt")
        (self.run / "source.txt").write_text("unstaged\n")
        (self.run / "new.txt").write_text("untracked\n")
        self.git(self.run, "config", "core.excludesFile", "/dev/null")
        (self.data / "attachments").mkdir()
        (self.data / "attachments" / "attachment.bin").write_bytes(b"\x00\x01")
        self.db = sqlite3.connect(self.data / "studio.db")
        self.addCleanup(self.db.close)
        self.db.executescript("""
            PRAGMA journal_mode=WAL;
            CREATE TABLE project_repos(project_id TEXT PRIMARY KEY, repo_path TEXT);
            CREATE TABLE agent_runs(id TEXT PRIMARY KEY,project_id TEXT,status TEXT,worktree TEXT,pid INT,progress_json TEXT);
            CREATE TABLE agent_attempts(id TEXT PRIMARY KEY, worktree_key TEXT,ownership_released INT);
            CREATE TABLE project_tasks(id TEXT PRIMARY KEY,plan_md TEXT);
            CREATE TABLE runtimes(pid INT,port INT,url TEXT,install_hash TEXT,installed_at TEXT,authorized_at TEXT,status TEXT);
            CREATE TABLE agent_capabilities(id TEXT);
        """)
        self.db.execute("INSERT INTO project_repos VALUES('project',?)", (str(self.repo),))
        self.db.execute("INSERT INTO agent_runs VALUES('run','project','ERROR',?,42,?)",
                        (str(self.run), json.dumps({"worktree": str(self.run)})))
        self.db.execute("INSERT INTO project_tasks VALUES('task','Approved plan')")
        self.db.execute("INSERT INTO runtimes VALUES(43,4000,'http://localhost:4000','hash','now','now','RUNNING')")
        self.db.execute("INSERT INTO agent_capabilities VALUES('hermes')")
        self.db.commit()

    def git(self, repo, *args):
        return subprocess.check_output(["git", "-C", str(repo), *args], env={
            "PATH": os.environ["PATH"], "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "/dev/null",
        }, stderr=subprocess.PIPE)

    def migrate(self, *args, expected=0):
        result = subprocess.run([sys.executable, str(SCRIPT), *args], capture_output=True, text=True)
        self.assertEqual(result.returncode, expected, result.stderr)
        return result

    def test_restore_preserves_linked_worktree_and_data_committed_to_wal(self):
        self.migrate("snapshot", self.data, self.bundle)
        self.migrate("restore", self.bundle, self.restored)
        relocated = self.restored / "data" / "worktrees" / "run"
        self.assertEqual(self.git(relocated, "status", "--porcelain"), self.git(self.run, "status", "--porcelain"))
        self.assertEqual(self.git(relocated, "show", ":source.txt"), b"staged\n")
        self.assertEqual((relocated / "source.txt").read_text(), "unstaged\n")
        self.assertEqual((relocated / "new.txt").read_text(), "untracked\n")
        self.assertEqual((self.restored / "data/attachments/attachment.bin").read_bytes(), b"\x00\x01")
        with sqlite3.connect(self.restored / "data" / "studio.db") as db:
            self.assertEqual(db.execute("SELECT plan_md FROM project_tasks").fetchone(), ("Approved plan",))
            self.assertEqual(db.execute("SELECT pid,worktree FROM agent_runs").fetchone(), (0, str(relocated)))
            self.assertEqual(db.execute("SELECT pid,port,status FROM runtimes").fetchone(), (0, 0, "STOPPED"))
            self.assertEqual(db.execute("SELECT count(*) FROM agent_capabilities").fetchone(), (0,))
        self.assertEqual(self.db.execute("SELECT pid FROM agent_runs").fetchone(), (42,))

    def test_reconciliation_and_integrity_are_required(self):
        self.db.execute("INSERT INTO agent_attempts VALUES('active',?,0)", (str(self.run),))
        self.db.commit()
        failed = self.migrate("snapshot", self.data, self.root / "rejected", expected=1)
        self.assertIn("still owns a worktree", failed.stderr)
        self.db.execute("UPDATE agent_attempts SET ownership_released=1")
        self.db.commit()
        self.migrate("snapshot", self.data, self.bundle)
        (self.bundle / "data/attachments/attachment.bin").write_bytes(b"tampered")
        failed = self.migrate("restore", self.bundle, self.restored, expected=1)
        self.assertIn("inventory differs", failed.stderr)
        self.assertFalse(self.restored.exists())


if __name__ == "__main__":
    unittest.main()
