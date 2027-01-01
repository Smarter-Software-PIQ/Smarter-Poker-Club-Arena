/**
 * LAW: an optional game or count argument that EVERY production caller leaves out is on this list, with its reason.
 *
 * Why (2026-12-28): on 2026-11-11 omahaTierRequirement was given its five- and six-card answers behind an optional
 * `holeCount = 4`. Its one caller never passed the count, nothing failed, and those answers have not run once. A default
 * that no caller overrides is a rule that is switched off without anybody having said so.
 *
 * Reads the source: every engine function with an optional parameter whose name is a game or a count, and every call by
 * that name in production code. It matches by NAME, so functions that share a name are not judged.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const SERVER = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const GAME_OR_COUNT =
  /hole|card|variant|game|count|seats|players|street|dealt|size|mode|tournament|hiLo|shortDeck|kind/i;
const TELEMETRY = 'a telemetry counter: the default is one event';
const CASH_READ = 'both the function and all its callers are cash only';

/** `function(parameter)`: why no caller passes it. A new entry needs a reason somebody read in the code. */
const LEFT_OUT: Readonly<Record<string, string>> = {
  'omahaTierRequirement(holeCount)':
    'KNOWN FAULT, measured and left: passing it in PLO6 mends the estimate but no gain in decisions was shown, in PLO5 it makes the estimate worse (2026-12-28)',
  'wiredTrack(sizeCap)': 'belongs to omahaMathCore; not read further on 2026-12-28',
  'holdemBetReadBarrelOf(mode)': 'both callers return for tournaments first',
  'holdemBetReadRaiseOf(mode)': CASH_READ,
  'holdemBetReadTurnOf(mode)': CASH_READ,
  'holdemBetReadTurnLineOf(mode)': CASH_READ,
  'activate(extraCountdownSeconds)':
    'production asks tryActivate; the calls counted here are of other functions with this name',
  'fromLegacyUnactedRiver(readPublicTournamentStage)':
    'the recovery of an old saved river passes no stage reader',
  'noteHorseActionClamped(count)': TELEMETRY,
  'noteHorseLegalizerDegraded(count)': TELEMETRY,
  'noteHorsePlanReevaluated(count)': TELEMETRY,
  'noteHorseStreetPrewarm(count)': TELEMETRY,
  'noteHorseTelemetryOpportunity(count)': TELEMETRY,
};

/** `function(parameter)` for every such argument that no caller passes. */
export function leftOutByEveryCaller(sources: ReadonlyArray<readonly [string, string]>): string[] {
  const optional = new Map<string, Array<{ index: number; name: string; at: string }>>();
  const calls = new Map<string, string[][]>();
  const add = <T>(map: Map<string, T[]>, key: string, value: T) => {
    const list = map.get(key);
    if (list) list.push(value);
    else map.set(key, [value]);
  };
  for (const [file, text] of sources) {
    const visit = (node: ts.Node): void => {
      const fn =
        (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) && node.name && node.body
          ? { name: node.name.getText(source), parameters: node.parameters }
          : ts.isVariableDeclaration(node) &&
              node.initializer &&
              (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
            ? { name: node.name.getText(source), parameters: node.initializer.parameters }
            : null;
      if (fn && file.startsWith('src/engine'))
        fn.parameters.forEach((p, index) => {
          if ((p.initializer || p.questionToken) && !p.dotDotDotToken)
            add(optional, fn.name, {
              index,
              name: p.name.getText(source),
              at: `${file}:${node.getStart(source)}`,
            });
        });
      if (ts.isCallExpression(node) && !node.arguments.some((a) => ts.isSpreadElement(a))) {
        const callee = node.expression;
        const name = ts.isIdentifier(callee)
          ? callee.text
          : ts.isPropertyAccessExpression(callee)
            ? callee.name.text
            : null;
        if (name)
          add(
            calls,
            name,
            node.arguments.map((a) => a.getText(source))
          );
      }
      ts.forEachChild(node, visit);
    };
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false);
    visit(source);
  }
  const out: string[] = [];
  for (const [fn, parameters] of optional) {
    const made = calls.get(fn);
    if (!made || new Set(parameters.map((p) => p.at)).size > 1) continue;
    for (const p of parameters)
      if (
        GAME_OR_COUNT.test(p.name) &&
        made.every((args) => args.length <= p.index || args[p.index] === 'undefined')
      )
        out.push(`${fn}(${p.name})`);
  }
  return out.sort();
}

describe('no game or count is left out by every caller without a reason', () => {
  it('finds the fault it was written for, and not a function one caller answers', () => {
    const rule = 'export function asks(tier: number, holeCount = 4) { return holeCount > tier; }';
    const find = (caller: string) =>
      leftOutByEveryCaller([
        ['src/engine/a.ts', rule],
        ['src/engine/b.ts', caller],
      ]);
    expect(find('asks(3); asks(4, undefined);')).toEqual(['asks(holeCount)']);
    expect(find('asks(3); asks(4, 6);')).toEqual([]);
    expect(find('')).toEqual([]);
  });

  it('the engine leaves out exactly the listed ones', () => {
    const files = execFileSync('git', ['ls-files', 'src/**/*.ts'], {
      cwd: SERVER,
      encoding: 'utf8',
      maxBuffer: 1e8,
    })
      .split('\n')
      .filter((f) => f && !/\.test\.ts$|test-support|\/testing\/|\/benchmark\/|\.d\.ts$/.test(f));
    expect(files.length).toBeGreaterThan(500);
    const found = leftOutByEveryCaller(
      files.map((f) => [f, readFileSync(join(SERVER, f), 'utf8')] as const)
    );
    expect(
      found,
      'a new name: pass the argument, or list it with the reason; a name gone: take it off the list'
    ).toEqual(Object.keys(LEFT_OUT).sort());
  }, 60_000);
});
