#!/usr/bin/env python3
"""Snapshot an idle Studio, relocate it to a new directory, and verify it.

The source instance remains authoritative. This tool never promotes a target,
copies credentials, starts an executor, or changes the source checkout.
"""
import argparse
from contextlib import closing
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import stat
import subprocess

DATA_FOLDERS = (
    "attachments", "downloads", "media", "workspaces", "worktrees", "plan-worktrees",
)
CACHE_FOLDERS = {"node_modules", ".next", ".turbo"}
EXCLUDED_NAMES = {".DS_Store", ".npmrc", ".netrc", ".pypirc", ".git-credentials", ".gitconfig"}
LIVE_STATUSES = {"QUEUED", "RUNNING", "PLANNING", "EXECUTING", "STOPPING", "UNCONFIRMED"}


def exclude(item):
    name = item.name
    if name in EXCLUDED_NAMES or name.startswith("._"):
        return True
    if name == ".env" and item.is_dir():
        return True
    if name == ".env" or name.startswith(".env."):
        return name not in {".env.example", ".env.sample", ".env.template"}
    return item.is_dir() and name in CACHE_FOLDERS


def copy_tree(source, target, skipped):
    if source.is_symlink() or not source.is_dir():
        raise ValueError(f"Expected an ordinary directory: {source}")
    source = source.resolve()
    validate_tree(source, exclude)

    def ignore(directory, names):
        ignored = [name for name in names if exclude(Path(directory) / name)]
        skipped.extend(str((Path(directory) / name).relative_to(source)) for name in ignored)
        return ignored

    shutil.copytree(source, target, symlinks=True, ignore=ignore)


def validate_tree(root, ignored=lambda _: False):
    for directory, folders, files in os.walk(root, followlinks=False):
        items = [Path(directory) / name for name in folders + files]
        folders[:] = [name for name in folders if not ignored(Path(directory) / name)]
        for item in items:
            if ignored(item):
                continue
            mode = item.lstat().st_mode
            if stat.S_ISLNK(mode):
                link = item.readlink()
                if link.is_absolute() or not (item.parent / link).resolve().is_relative_to(root):
                    raise ValueError(f"Symlink leaves its data root: {item}")
            elif not (stat.S_ISDIR(mode) or stat.S_ISREG(mode)):
                raise ValueError(f"Unsupported file type: {item}")


def project_key(value):
    if not isinstance(value, str) or not re.fullmatch(r"[a-zA-Z0-9_-]+", value):
        raise ValueError("Invalid project identifier")
    return value


def absolute_path(value):
    location = Path(value)
    if not location.is_absolute() or ".." in location.parts:
        raise ValueError(f"Expected a normalized absolute path: {value}")
    return location


def git(directory, *args):
    return subprocess.run(
        ["git", "-c", "core.hooksPath=/dev/null", "-C", str(directory), *args],
        check=True, capture_output=True, env={"PATH": os.environ.get("PATH", "/usr/bin:/bin"),
                                             "GIT_OPTIONAL_LOCKS": "0", "GIT_CONFIG_NOSYSTEM": "1",
                                             "GIT_CONFIG_GLOBAL": "/dev/null"},
    ).stdout


def git_state(directory):
    return {
        "head": git(directory, "rev-parse", "HEAD").decode().strip(),
        "status": git(directory, "status", "--porcelain=v1", "-z", "--untracked-files=all").hex(),
        "branches": git(directory, "for-each-ref", "--format=%(refname) %(objectname)", "refs/heads").decode(),
    }


def hash_file(path):
    with path.open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()


def inventory(root):
    result = {}
    for file in sorted(root.rglob("*")):
        rel = file.relative_to(root).as_posix()
        if rel == "manifest.json":
            continue
        mode = file.lstat().st_mode
        if stat.S_ISLNK(mode):
            result[rel] = ["link", str(file.readlink())]
        elif stat.S_ISREG(mode):
            result[rel] = ["file", hash_file(file)]
        elif not stat.S_ISDIR(mode):
            raise ValueError(f"Unsupported file type: {rel}")
    return result


def db_open(path, readonly=False):
    connection = sqlite3.connect(path.resolve().as_uri() + ("?mode=ro" if readonly else "?mode=rw"), uri=True)
    connection.row_factory = sqlite3.Row
    return connection


def db_check(connection):
    if [row[0] for row in connection.execute("PRAGMA integrity_check")] != ["ok"]:
        raise ValueError("SQLite integrity_check failed")
    if connection.execute("PRAGMA foreign_key_check").fetchone():
        raise ValueError("SQLite foreign_key_check failed")


def tables(connection):
    return {row[0] for row in connection.execute("SELECT name FROM sqlite_master WHERE type='table'")}


def require_idle(connection):
    live = [(row["id"], row["status"]) for row in connection.execute("SELECT id,status FROM agent_runs")
            if row["status"] in LIVE_STATUSES]
    if live:
        raise ValueError(f"An AI run needs reconciliation before migration: {live}")
    if "agent_attempts" in tables(connection):
        reserved = connection.execute("SELECT id FROM agent_attempts WHERE ownership_released=0").fetchone()
        if reserved:
            raise ValueError(f"An AI attempt still owns a worktree: {reserved[0]}")


def clean_repo_config(repo):
    hooks = repo / ".git/hooks"
    if hooks.is_dir() and any(not item.name.endswith(".sample") for item in hooks.iterdir()):
        raise ValueError("Custom Git hooks require manual review before migration")
    config = repo / ".git/config"
    if config.is_symlink() or not config.is_file():
        raise ValueError("Expected a regular Git config file")
    for line in config.read_text().splitlines():
        if re.search(r"\b(?:hooksPath|worktree|sshCommand|helper|fsmonitor|alternates)\s*=", line, re.I):
            raise ValueError("Git configuration requires manual review before migration")
        if re.search(r"^\s*\[(?:include|includeIf|filter|credential|url)\b", line, re.I):
            raise ValueError("Git configuration includes an external or executable dependency")
        if re.search(r"https?://[^/\s]+@", line):
            raise ValueError("Remove credentials embedded in the Git URL before migration")
    if (repo / ".git/objects/info/alternates").exists():
        raise ValueError("Git object alternates must be consolidated before migration")


def empty_destination(target):
    if target.exists() or target.is_symlink():
        raise ValueError("Use a new, nonexistent destination")
    target.mkdir(mode=0o700)


def snapshot(data, target):
    data, target = data.resolve(), target.absolute()
    if target.resolve().is_relative_to(data):
        raise ValueError("Store the snapshot outside the live data tree")
    empty_destination(target)
    (target / "data").mkdir()
    (target / "repos").mkdir()
    with closing(db_open(data / "studio.db", readonly=True)) as source:
        with closing(sqlite3.connect(target / "data/studio.db")) as saved:
            source.backup(saved)
            saved.row_factory = sqlite3.Row
            db_check(saved)
            require_idle(saved)
            repos = [dict(row) for row in saved.execute("SELECT project_id,repo_path FROM project_repos")]
            worktrees = [dict(row) for row in saved.execute("SELECT id,project_id,worktree FROM agent_runs WHERE worktree != ''")]
    skipped = {}
    for folder in DATA_FOLDERS:
        if (data / folder).exists():
            copy_tree(data / folder, target / "data" / folder, skipped.setdefault(folder, []))
    valid_repos = {}
    for repo in repos:
        project = project_key(repo["project_id"])
        source = Path(repo["repo_path"]).resolve(strict=True)
        if not (source / ".git").is_dir() or (source / ".git").is_symlink():
            raise ValueError("An ordinary linked source repository is required")
        clean_repo_config(source)
        repo["repo_path"] = str(source)
        repo["state"] = git_state(source)
        copy_tree(source, target / "repos" / project, skipped.setdefault(f"repos/{project}", []))
        valid_repos[project] = source
    for run in worktrees:
        source = Path(run["worktree"]).resolve(strict=True)
        if not source.is_relative_to(data / "worktrees"):
            raise ValueError("Only settled execution worktrees under data/worktrees can be migrated")
        common = Path(git(source, "rev-parse", "--path-format=absolute", "--git-common-dir").decode().strip()).resolve()
        if common != valid_repos[run["project_id"]] / ".git":
            raise ValueError("The Studio run and linked source use different Git metadata")
        run["state"] = git_state(source)
    for repo in repos:
        if git_state(Path(repo["repo_path"])) != repo["state"]:
            raise ValueError("Source Git state changed during capture. Take a new snapshot.")
    for run in worktrees:
        if git_state(Path(run["worktree"])) != run["state"]:
            raise ValueError("Worktree Git state changed during capture. Take a new snapshot.")
    manifest = {"format": 1, "sourceData": str(data), "repositories": repos, "worktrees": worktrees,
                "excluded": skipped, "objects": inventory(target)}
    (target / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    print(f"Snapshot verified: {len(manifest['objects'])} objects, {len(repos)} repos, {len(worktrees)} worktrees")


def restore(bundle, target):
    bundle, target = bundle.resolve(), target.absolute()
    manifest_file = bundle / "manifest.json"
    if manifest_file.is_symlink() or not manifest_file.is_file():
        raise ValueError("Expected a regular manifest file")
    manifest = json.loads(manifest_file.read_text())
    if manifest["format"] != 1 or inventory(bundle) != manifest["objects"]:
        raise ValueError("Snapshot inventory differs from manifest")
    mappings = [(absolute_path(manifest["sourceData"]), target / "data")]
    for repo in manifest["repositories"]:
        project = project_key(repo["project_id"])
        mappings.append((absolute_path(repo["repo_path"]), target / "repos" / project))
        clean_repo_config(bundle / "repos" / project)
    for name in ("data", "repos"):
        root = bundle / name
        if root.is_symlink() or not root.is_dir():
            raise ValueError("Expected a regular snapshot directory")
        validate_tree(root)
    empty_destination(target)
    shutil.copytree(bundle / "data", target / "data", symlinks=True)
    shutil.copytree(bundle / "repos", target / "repos", symlinks=True)

    def map_path(value, required=False):
        if not value:
            return value
        location = absolute_path(value)
        for old, new in mappings:
            if location.is_relative_to(old):
                return str(new / location.relative_to(old))
        if required:
            raise ValueError(f"Unmapped working path: {value}")
        return value

    def map_json(value):
        if isinstance(value, str) and value.startswith("/"):
            return map_path(value)
        if isinstance(value, dict):
            return {key: map_json(child) for key, child in value.items()}
        if isinstance(value, list):
            return [map_json(child) for child in value]
        return value

    for run in manifest["worktrees"]:
        dest = Path(map_path(run["worktree"], required=True))
        if not dest.resolve().is_relative_to(target.resolve() / "data/worktrees"):
            raise ValueError("Worktree leaves the execution directory")
        dotgit = dest / ".git"
        if dotgit.is_symlink() or not dotgit.is_file():
            raise ValueError("Expected a regular linked worktree pointer")
        value = dotgit.read_text()
        if not value.startswith("gitdir: "):
            raise ValueError("Expected a linked Git worktree")
        metadata = Path(map_path(value.removeprefix("gitdir: ").strip(), required=True))
        gitdirs = target.resolve() / "repos" / project_key(run["project_id"]) / ".git/worktrees"
        pointer = metadata / "gitdir"
        if not metadata.resolve().is_relative_to(gitdirs) or pointer.is_symlink() or not pointer.is_file():
            raise ValueError("Worktree metadata leaves its linked repository")
        dotgit.write_text(f"gitdir: {metadata}\n")
        pointer.write_text(str(dotgit) + "\n")
        if git_state(dest) != run["state"]:
            raise ValueError("Restored worktree differs from the captured Git state")
    for repo in manifest["repositories"]:
        destination = target / "repos" / repo["project_id"]
        if git_state(destination) != repo["state"]:
            raise ValueError("Restored repository differs from the captured Git state")

    with closing(db_open(target / "data/studio.db")) as db, db:
        require_idle(db)
        for table, field in (("builds", "workspace_path"), ("project_repos", "repo_path"),
                             ("agent_runs", "worktree"), ("agent_attempts", "worktree_key")):
            if table not in tables(db):
                continue
            for row in db.execute(f"SELECT id,{field} FROM {table} WHERE {field} != ''" if table != "project_repos"
                                  else f"SELECT project_id AS id,{field} FROM {table} WHERE {field} != ''").fetchall():
                mapped = map_path(row[field], required=True)
                if not Path(mapped).is_dir():
                    raise ValueError(f"Missing relocated path for {table}: {mapped}")
                key = "project_id" if table == "project_repos" else "id"
                db.execute(f"UPDATE {table} SET {field}=? WHERE {key}=?", (mapped, row["id"]))
        for table, field in (("builds", "meta_json"), ("agent_runs", "progress_json")):
            if field not in {row[1] for row in db.execute(f"PRAGMA table_info({table})")}:
                continue
            for row in db.execute(f"SELECT id,{field} FROM {table}").fetchall():
                old = json.loads(row[field])
                new = map_json(old)
                if new != old:
                    db.execute(f"UPDATE {table} SET {field}=? WHERE id=?", (json.dumps(new), row["id"]))
        db.execute("UPDATE runtimes SET pid=0,port=0,url='',install_hash='',installed_at='',"
                   "authorized_at='',status='STOPPED' WHERE pid!=0 OR port!=0 OR url!='' OR install_hash!='' OR authorized_at!=''")
        db.execute("UPDATE agent_runs SET pid=0 WHERE pid!=0")
        db.execute("DELETE FROM agent_capabilities")
        db_check(db)
    print("Restored and verified SQLite, Git refs, worktree status and snapshot checksums.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    actions = parser.add_subparsers(dest="action", required=True)
    for name in ("snapshot", "restore"):
        action = actions.add_parser(name)
        action.add_argument("source", type=Path)
        action.add_argument("destination", type=Path)
    args = parser.parse_args()
    try:
        {"snapshot": snapshot, "restore": restore}[args.action](args.source, args.destination)
    except (OSError, KeyError, ValueError, sqlite3.Error, subprocess.CalledProcessError) as error:
        parser.exit(1, f"Migration aborted: {error}\n")


if __name__ == "__main__":
    main()
