/**
 * Unit tests for Follow Active helpers (node:test, vscode-free).
 */
const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const {
  sessionIdFromProgressPath,
  shouldFollowFromProgressTail,
  sliceNewBytes,
} = require('../out/followActive.js');

describe('sessionIdFromProgressPath', () => {
  it('extracts id from …/abc.progress.jsonl', () => {
    assert.equal(
      sessionIdFromProgressPath('/ws/.cursor/.session/abc.progress.jsonl'),
      'abc',
    );
    assert.equal(
      sessionIdFromProgressPath(
        '/ws/.cursor/.session/0152146d-8604-41b0-bc29-dd673db06eae.progress.jsonl',
      ),
      '0152146d-8604-41b0-bc29-dd673db06eae',
    );
  });

  it('returns null for turns / json / other', () => {
    assert.equal(sessionIdFromProgressPath('/ws/abc.turns.jsonl'), null);
    assert.equal(sessionIdFromProgressPath('/ws/abc.json'), null);
    assert.equal(sessionIdFromProgressPath('/ws/abc.lock'), null);
    assert.equal(sessionIdFromProgressPath(''), null);
  });
});

describe('shouldFollowFromProgressTail', () => {
  it('true when a JSON line has kind=prompt', () => {
    const tail = [
      JSON.stringify({ kind: 'thought', at: '1' }),
      JSON.stringify({ kind: 'prompt', text: 'hi' }),
    ].join('\n');
    assert.equal(shouldFollowFromProgressTail(tail), true);
  });

  it('false for thought-only tail', () => {
    const tail = JSON.stringify({ kind: 'thought' }) + '\n';
    assert.equal(shouldFollowFromProgressTail(tail), false);
  });

  it('false for subagent_start-only', () => {
    const tail = JSON.stringify({ kind: 'subagent_start', id: 'x' }) + '\n';
    assert.equal(shouldFollowFromProgressTail(tail), false);
  });

  it('true when prompt appears among mixed kinds', () => {
    const tail = [
      JSON.stringify({ kind: 'shell' }),
      JSON.stringify({ kind: 'response' }),
      JSON.stringify({ kind: 'prompt' }),
      JSON.stringify({ kind: 'thought' }),
    ].join('\n');
    assert.equal(shouldFollowFromProgressTail(tail), true);
  });

  it('ignores invalid JSON lines', () => {
    const tail = 'not-json\n' + JSON.stringify({ kind: 'prompt' }) + '\n';
    assert.equal(shouldFollowFromProgressTail(tail), true);
    assert.equal(shouldFollowFromProgressTail('not-json\n{bad'), false);
  });
});

describe('sliceNewBytes', () => {
  it('returns only new bytes when size grows', () => {
    const full = Buffer.from('AAAAAAAAAAhello', 'utf8');
    assert.equal(sliceNewBytes(10, full), 'hello');
  });

  it('returns full text when size shrinks (truncate)', () => {
    const buf = Buffer.from('new-content', 'utf8');
    assert.equal(sliceNewBytes(100, buf), 'new-content');
  });

  it('returns empty when size unchanged', () => {
    const buf = Buffer.from('same', 'utf8');
    assert.equal(sliceNewBytes(4, buf), '');
  });

  it('returns full text when prevSize is 0', () => {
    const buf = Buffer.from('all', 'utf8');
    assert.equal(sliceNewBytes(0, buf), 'all');
  });
});
