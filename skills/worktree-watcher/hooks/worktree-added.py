#!/usr/bin/env python3
"""
PostToolUse hook on Bash: records the session against any worktree a plain
`git worktree add` created, so agents that skip the skill's script, such as
subagents handed a raw command, still leave the panel a session to resume.

The skill's script runs `git worktree add` inside itself, so its Bash command
never matches here; and a session already in the file is never added twice.

Wire up in ~/.claude/settings.json:
  "PostToolUse": [{ "matcher": "Bash", "hooks": [{ "type": "command",
    "command": "~/.claude/skills/worktree-watcher/hooks/worktree-added.py" }] }]

Never fails the tool call: every path exits 0.
"""
import json
import os
import shlex
import subprocess
import sys
from datetime import datetime, timezone

SEPARATORS = {'&&', '||', ';', '|', '&', '\n', '(', ')'}
# `git worktree add` options that take a value as the next word.
VALUED_OPTIONS = {'-b', '-B', '--reason'}


def worktrees_added(command, cwd):
    """Absolute paths of the worktrees `command` adds, following `cd` and `git -C`."""
    lexer = shlex.shlex(command, posix=True, punctuation_chars=';&|()')
    lexer.whitespace_split = True
    lexer.commenters = ''
    try:
        words = list(lexer)
    except ValueError:
        return []
    found = []
    here = cwd
    for segment in split(words):
        if segment[:1] == ['cd'] and len(segment) > 1:
            here = resolve(segment[1], here)
            continue
        path = added_path(segment, here)
        if path:
            found.append(path)
    return found


def split(words):
    segment = []
    for word in words:
        if word in SEPARATORS:
            if segment:
                yield segment
            segment = []
        else:
            segment.append(word)
    if segment:
        yield segment


def added_path(segment, here):
    if not segment or os.path.basename(segment[0]) != 'git':
        return None
    index, directory = 1, here
    while index < len(segment) and segment[index].startswith('-'):
        if segment[index] == '-C' and index + 1 < len(segment):
            directory = resolve(segment[index + 1], directory)
            index += 2
        elif segment[index] == '-c':
            index += 2
        else:
            index += 1
    if segment[index:index + 2] != ['worktree', 'add']:
        return None
    rest = segment[index + 2:]
    position = 0
    while position < len(rest):
        word = rest[position]
        if word == '--':
            position += 1
            break
        if word in VALUED_OPTIONS:
            position += 2
        elif word.startswith('-'):
            position += 1
        else:
            break
    return resolve(rest[position], directory) if position < len(rest) else None


def resolve(path, base):
    return os.path.normpath(os.path.join(base, os.path.expanduser(path)))


def record(worktree, session_id):
    if '.worktrees/' not in worktree or not os.path.isfile(os.path.join(worktree, '.git')):
        return
    admin = subprocess.run(
        ['git', '-C', worktree, 'rev-parse', '--absolute-git-dir'],
        capture_output=True, text=True, timeout=5
    ).stdout.strip()
    if not admin:
        return
    sidecar = os.path.join(admin, 'worktree-watcher', 'claude-sessions')
    os.makedirs(os.path.dirname(sidecar), exist_ok=True)
    try:
        with open(sidecar) as existing:
            if any(line.startswith(session_id) for line in existing):
                return
    except FileNotFoundError:
        pass
    now = datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
    with open(sidecar, 'a') as out:
        out.write(f'{session_id} {now}\n')


def main():
    try:
        payload = json.load(sys.stdin)
    except ValueError:
        return
    command = (payload.get('tool_input') or {}).get('command') or ''
    if 'worktree' not in command or 'add' not in command:
        return
    session_id = payload.get('session_id') or os.environ.get('CLAUDE_CODE_SESSION_ID')
    if not session_id:
        return
    for worktree in worktrees_added(command, payload.get('cwd') or os.getcwd()):
        record(worktree, session_id)


if __name__ == '__main__':
    try:
        main()
    except Exception:
        pass
    sys.exit(0)
