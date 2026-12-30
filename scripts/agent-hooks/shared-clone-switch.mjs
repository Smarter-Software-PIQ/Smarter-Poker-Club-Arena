// THE SHARED CLONE STAYS ON main: refuse the switch BEFORE git runs (2026-12-30).
//
// ~/Documents/club-arena is every agent's shared clone (CLAUDE.md 10.87 rule 6).
// Git has no hook that can refuse a checkout before it rewrites the tree, and a
// reference-transaction refusal leaves the tree on the target branch with HEAD on
// main, which is worse. So the refusal sits where the command is still only text:
// refuse-shared-clone-switch.sh beside this file, a PreToolUse hook on Bash.
//
// On 2026-12-30 a failed `cd` left a shell in the shared clone and the branch switch
// after it ran there. That came through the Mac's host_terminal, whose default folder
// was the shared clone; that default is now the home folder, where git refuses.
//
// It reads the command, follows its `cd`s, and names the first `git switch`,
// `git checkout` or `gh pr checkout` that would move the shared clone off main.
// It is a seatbelt for accidents, not a sandbox: what it cannot read, it passes.

import { existsSync, realpathSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const real = (p) => {
  try {
    return realpathSync(p);
  } catch {
    return null;
  }
};
const isDir = (p) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/** Is `dir` inside the shared clone's own working tree (not a linked worktree in it)? */
export function inSharedClone(dir, home = os.homedir()) {
  const clone = real(path.join(home, 'Documents/club-arena'));
  let at = real(dir);
  if (!clone || !at) return false;
  for (;;) {
    if (existsSync(path.join(at, '.git'))) return at === clone && isDir(path.join(at, '.git'));
    const up = path.dirname(at);
    if (up === at) return false;
    at = up;
  }
}

// Words and operators of a shell command, quotes honoured, heredoc bodies dropped.
function segments(command) {
  const text = command
    .replace(/<<-?\s*(['"]?)([A-Za-z_]\w*)\1([^\n]*)\n[\s\S]*?\n[ \t]*\2(?=\n|$)/g, '$3')
    .replace(/\\\n/g, ' ');
  const out = [[]];
  let word = null;
  let quote = '';
  const endWord = () => {
    if (word !== null) out[out.length - 1].push(word);
    word = null;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === quote) quote = '';
      else if (c === '\\' && quote === '"') word += text[++i] ?? '';
      else word += c;
    } else if (c === "'" || c === '"') {
      quote = c;
      word ??= '';
    } else if (c === '\\') word = (word ?? '') + (text[++i] ?? '');
    else if (c === '#' && word === null) {
      while (i + 1 < text.length && text[i + 1] !== '\n') i++;
    } else if (';&|\n(){}`'.includes(c) && !(c === '{' && word?.endsWith('$'))) {
      if ((c === '{' || c === '}') && word !== null) word += c;
      else {
        endWord();
        if (out[out.length - 1].length) out.push([]);
      }
    } else if (c === '{') word += c;
    else if (/\s/.test(c)) endWord();
    else word = (word ?? '') + c;
  }
  endWord();
  return out.filter((s) => s.length);
}

const expand = (word, home) =>
  word.replace(/^~(?=\/|$)/, home).replace(/\$\{HOME\}|\$HOME\b/g, home);

const PREFIX = new Set([
  'command',
  'exec',
  'time',
  'nice',
  'nohup',
  'env',
  'sudo',
  'then',
  'do',
  'else',
  'if',
  '!',
]);

function movesHead(sub, args, cwd) {
  const flags = args.filter((a) => a.startsWith('-') && a !== '-');
  const names = args.filter((a) => !a.startsWith('-') || a === '-');
  if (flags.includes('-h') || flags.includes('--help')) return false;
  const moves = /^(-[bBcCdt]|--(create|force-create|orphan|detach|track)(=.*)?)$/;
  if (sub === 'switch')
    return flags.some((f) => moves.test(f)) || names[0] !== 'main' || names.length > 1;
  // checkout: with `--`, `-p` or a path it restores files and leaves HEAD alone.
  if (flags.some((f) => moves.test(f))) return true;
  if (args.includes('--') || flags.some((f) => /^(-p|--patch|--pathspec-from-file.*)$/.test(f)))
    return false;
  if (names.length !== 1 || names[0] === 'main') return false;
  return !existsSync(path.resolve(cwd, names[0]));
}

/** The first command that would move the shared clone off main, or null. */
export function sharedCloneSwitch(command, cwd, home = os.homedir(), depth = 0) {
  let at = cwd;
  for (const words of segments(String(command))) {
    let w = words;
    while (w.length && (PREFIX.has(w[0]) || /^[A-Za-z_]\w*=/.test(w[0]))) w = w.slice(1);
    const tool = path.basename(w[0] ?? '');
    if (tool === 'cd') {
      const to = expand(w.slice(1).find((a) => !/^-./.test(a) && a !== '--') ?? home, home);
      // A cd that would fail leaves the shell where it was, exactly like the shell.
      if (isDir(path.resolve(at, to))) at = path.resolve(at, to);
      continue;
    }
    if (/^(ba|z|da)?sh$/.test(tool) && depth < 3) {
      const c = w.findIndex((a, i) => i > 0 && /^-[a-z]*c$/.test(a));
      const hit = c > 0 && w[c + 1] ? sharedCloneSwitch(w[c + 1], at, home, depth + 1) : null;
      if (hit) return hit;
      continue;
    }
    if (tool === 'gh' && w[1] === 'pr' && w[2] === 'checkout' && inSharedClone(at, home))
      return w.join(' ');
    if (tool !== 'git') continue;
    let dir = at;
    let i = 1;
    for (; i < w.length && w[i].startsWith('-'); i++) {
      if (w[i] === '-C') dir = path.resolve(dir, expand(w[++i] ?? '.', home));
      else if (['-c', '--git-dir', '--work-tree', '--namespace'].includes(w[i])) i++;
    }
    if ((w[i] === 'switch' || w[i] === 'checkout') && movesHead(w[i], w.slice(i + 1), dir))
      if (inSharedClone(dir, home)) return w.join(' ');
  }
  return null;
}

export function refusal(hit) {
  return [
    `REFUSED, nothing was run: \`${hit}\` would move the shared clone off main.`,
    '~/Documents/club-arena is shared by every agent on this Mac and stays on main',
    '(CLAUDE.md 10.87 rule 6). If you meant your own worktree, the cd before this did not',
    'take you there: check the path. To start a branch, claim a worktree:',
    '  bash scripts/agent-workspace.sh <your-name> <branch-slug>',
    'To put the clone back on main, `git switch main` is allowed.',
  ].join('\n');
}
