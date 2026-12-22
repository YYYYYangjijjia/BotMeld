import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FailureLoop, observeShell } from '../src/work/failure-loop.ts';

test('shell repeated failures require distinct calls, no progress and the same outcome',()=>{
  const guard = new FailureLoop();
  let id = 0;
  const fail = (command='python3 check.py', output='error',exitCode=1) => {
    const result = {type:'tool.completed' as const, turnId:'t',itemId:String(++id),tool:'commandExecution',
      cwd:'/data',command,exitCode,output};
    const action = guard.track(result);
    assert.equal(guard.track(result),undefined);
    return action;
  };
  for(let i=0;i<25;i++) assert.equal(fail('curl localhost/health'),undefined);
  for(let i=0;i<25;i++) assert.equal(fail(undefined,String(i)),undefined);
  for(let i=0;i<4;i++) assert.equal(fail(),undefined);
  assert.equal(fail(undefined,'',0),undefined);
  for(let i=1;i<=20;i++) assert.equal(fail(),i===5?'warn':i===20?'pause':undefined);
  assert.equal(guard.stalled(),true);
  assert.equal(fail('python3 fixed.py'),undefined);
  assert.equal(guard.stalled(),false);
});

test('split Bash and execute events distinguish error output and long command suffixes privately',()=>{
  for(const tool of ['Bash','execute']) {
    const guard = new FailureLoop();
    for(let i=0;i<32;i++) {
      const fields={turnId:'t',itemId:String(i),tool};
      const start={...fields,type:'tool.started' as const};
      observeShell(start,'x'.repeat(3000)+Math.min(i,16),'/cwd',undefined);
      guard.track(start);
      const done={...fields,type:'tool.completed' as const,status:'failed'};
      observeShell(done,undefined,undefined,'secret'+Math.min(i,27));
      assert.equal(guard.track(done),i===31?'warn':undefined);
      assert.ok(!JSON.stringify(done).includes('secret'));
    }
  }
});
