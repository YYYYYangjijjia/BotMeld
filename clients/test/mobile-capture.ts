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
    const start = () => Reflect.get(window,'fixture').recordVoice(api,{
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
    return {immediate,waiting,sent,discarded,disabled:log};
  },kind);
  assert.deepEqual(results.immediate,['mic','status']);
  assert.deepEqual(results.waiting,['stop']);
  assert.deepEqual(results.sent,['open','pcm1','pcm2','pcm3','finish','complete']);
  assert.deepEqual(results.discarded,['mic','status','stop','cancel','discard']);
  assert.deepEqual(results.disabled,['mic','status','stop','cancel','speech_disabled']);
  await page.close();
}
