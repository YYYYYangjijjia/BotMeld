import assert from 'node:assert/strict';
import { build } from 'esbuild';
import type { Browser } from 'playwright';
import type { VoiceInput, VoiceOutput } from '../src/speech.ts';

// Control permission, worklet frames and Server timing independently. Include
// the final partial buffer and a cancelled press before gesture recognition.
export async function checkCapture(browser: Browser, kind: 'android' | 'ios') {
  const page = await browser.newPage();
  const bundle = await build({entryPoints:['src/recording.ts'], bundle:true, format:'iife',
    globalName:'fixture', write:false});
  await page.setContent('<base href="https://localhost/">');
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  const results = await page.evaluate(async kind => {
    const tick = () => new Promise(resolve => setTimeout(resolve,0));
    const log:string[] = [];
    let emit:(frame:{kind:string;event:VoiceOutput})=>void, id = '';
    let status:(enabled:boolean)=>void;
    const api = {
      call: () => new Promise(resolve => {
        log.push('status');
        status = enabled => resolve({configured:true,enabled});
      }),
      platform: {
        kind,
        subscribe: (listener:typeof emit) => {emit = listener; return () => {};},
        voice: async (frame:VoiceInput) => {
          log.push(frame.action==='audio' ? 'pcm'+frame.bytes[0] : frame.action);
          if (frame.action === 'open' && frame.route !== 'relay') log.push(String(frame.route));
          id = frame.id;
          return {ok:true};
        },
      },
    };
    const track = {stop:()=>log.push('stop')};
    Object.defineProperty(navigator,'mediaDevices',{value:{getUserMedia:async () => {
      log.push('mic');
      return {getTracks:()=>[track],getAudioTracks:()=>[track]};
    }}});
    let audio = (_:number):void => { throw Error('Microphone not connected'); };
    Object.assign(window,{
      AudioContext: class {
        sampleRate = 16000;
        audioWorklet = {addModule:async () => {}};
        async resume() {}
        async close() {}
        createMediaStreamSource() {return {connect:()=>{}};}
      },
      AudioWorkletNode: class {
        port = {
          onmessage: (_:unknown) => {},
          postMessage: () => {audio(3); this.port.onmessage({data:{done:true}});},
        };
        connect() {audio = n => this.port.onmessage({data:{bytes:new Uint8Array([n]),peak:1}});}
        disconnect() {}
      },
    });
    const fixture = Reflect.get(window,'fixture');
    const start = (options = {}) => fixture.recordVoice(api,{
      ...options,
      provisional:true, names:[], files:[], change:()=>{},
      done:(text:string,reason?:string)=>log.push(reason ?? text),
    });
    const first = start();
    const immediate = log.splice(0);
    await tick();
    audio(1);
    first.confirm();
    audio(2);
    first.finish();
    const waiting = log.splice(0);
    status!(true);
    await tick();
    emit!({kind:'voice',event:{id,kind:'final',text:'complete'}});
    const sent = log.splice(0);
    const second = start();
    await tick();
    audio(4);
    status!(true);
    await tick();
    second.abort('discard');
    await tick();
    const discarded = log.splice(0);
    const third = start();
    await tick();
    audio(5);
    third.confirm();
    status!(false);
    await tick();
    const disabled = log.splice(0);
    // Prime while online, then start a new press with the Server unavailable.
    // Both direct routes must retain the first frame and the final worklet tail.
    Object.assign(api.platform, { speechKey: async () => {
      log.push('sync');
      return {ok:true,data:true};
    }});
    Object.assign(api, {call: async () => ({configured:true,enabled:true,manage:true,
      syncAvailable:true,revision:'first',delay:'medium',useHotwords:false})});
    const source = {deviceId:'phone',route:'synced'};
    await fixture.recordingProfile(api,source);
    Object.assign(api, {call: async () => { throw Error('unexpected_server_request'); }});
    for (const route of ['synced','local']) {
      const direct = start({...source,route,offline:true});
      await tick();
      audio(6);
      direct.confirm();
      await tick();
      audio(7);
      direct.finish();
      await tick();
      emit!({kind:'voice',event:{id,kind:'final',text:'complete'}});
    }
    return {immediate,waiting,sent,discarded,disabled,direct:log};
  },kind);
  assert.deepEqual(results.immediate,['mic','status']);
  assert.deepEqual(results.waiting,['stop']);
  assert.deepEqual(results.sent,['open','pcm1','pcm2','pcm3','finish','complete']);
  assert.deepEqual(results.discarded,['mic','status','stop','cancel','discard']);
  assert.deepEqual(results.disabled,['mic','status','stop','cancel','speech_disabled']);
  assert.deepEqual(results.direct,['sync', ...['synced','local'].flatMap(route =>
    ['mic','open',route,'pcm6','pcm7','pcm3','stop','finish','complete'])]);
  await page.close();
}
