import { Fault, inputText, safeId, type Dict } from './common.ts';
import type { Ref } from './commands.ts';
import { eligible, restricted, type History } from './history.ts';
import { visibleMessage, type Messages } from './messages.ts';
import { residentWorker } from './recall.ts';
import type { Entry, State, Work } from './store.ts';
import { fields, localId, oneOf, tracksMatters, type Member } from './work/model.ts';
import type { WorkService } from './work/service.ts';
import { localTool } from './work/tools.ts';

const states = ['active','archived','cancelled'] as const;
export type Matter = {
  id:string; title:string; status:typeof states[number]; updatedAt:number; version:number; count:number; reason?:string;
};
type Tag = Pick<Matter,'id'|'title'>;
export type MatterMessage = ReturnType<Messages['present']> & {matters?:Tag[]};
export type MatterResult = {items:Matter[]; matter?:Matter; messages:MatterMessage[]; nextOffset?:number; pairs?:{paired:number;review:Ref[]}};

export function supportsMatters(member:Member) {
  return !member.quick && !member.departure &&
    (member.role==='bot' || (member.scope.kind==='private' && residentWorker(member)));
}

export const matterRule =
  'Quietly tag explicit or sustained direct-chat follow-ups with matter_track unless tracking is off. Change matterTracking via work_configure_bot only on human request. Current-topic replies inherit the tag. Skip casual or ambiguous mentions.';

function label(value:unknown, limit:number) {
  const text=inputText(value,limit).trim();
  if (restricted.test(text) || /[\r\n\u202a-\u202e\u2066-\u2069]/.test(text)) throw new Fault('invalid_text',400);
  return text;
}

function offset(value:unknown) {
  if (value===undefined) return 0;
  if (typeof value!=='number' || !Number.isSafeInteger(value) || value<0) throw new Fault('invalid_query',400);
  return value;
}

// A manager can answer the human asynchronously after a Worker delivers.
// Only the final response in the originating private conversation qualifies.
const resultTurn = `FROM dispatches d JOIN tasks t ON t.id=d.task
  WHERE json_extract(d.data,'$.kind')='result' AND d.status='delivered'
    AND json_extract(t.data,'$.origin.sessionId')=d.session
    AND json_extract(t.data,'$.scope.kind')='private' AND json_extract(t.data,'$.stale') IS NOT 1`;
const returned = `json_extract(m.detail,'$.source')='bot' AND json_extract(m.detail,'$.direction')='out'
  AND json_extract(m.detail,'$.status')='complete'
  AND EXISTS (SELECT 1 ${resultTurn} AND d.session=m.session AND d.turn=m.turn
    AND d.task=json_extract(m.detail,'$.taskId'))`;

// Devices can see the current original, including partial replies. Never show
// mixed-in task traffic, quick chat links or replies to withdrawn inputs.
const visible = `${visibleMessage}
  AND (json_extract(m.detail,'$.taskId') IS NULL OR (${returned})) AND json_extract(m.detail,'$.requestId') IS NULL
  AND NOT EXISTS (SELECT 1 FROM quick_links q WHERE q.session=m.session AND q.message=m.id)
  AND ((json_extract(m.detail,'$.source')='user' AND json_extract(m.detail,'$.phase')='input')
    OR (json_extract(m.detail,'$.direction')='out' AND coalesce(json_extract(m.detail,'$.phase'),'final_answer')='final_answer'
      AND json_array_length(m.detail,'$.references')>0
      AND NOT EXISTS (SELECT 1 FROM json_each(m.detail,'$.references') r WHERE NOT EXISTS (
        SELECT 1 FROM messages n WHERE n.session=m.session AND n.id=json_extract(r.value,'$.messageId')
          AND n.version=json_extract(r.value,'$.version') AND json_extract(n.detail,'$.withdrawn') IS NOT 1
          AND json_extract(n.detail,'$.hidden') IS NOT 1 AND json_extract(n.detail,'$.source')='user'
          AND NOT EXISTS (SELECT 1 FROM messages v WHERE v.session=n.session AND v.id=n.id AND v.version>n.version)))))`;
const linked = `FROM matter_links l JOIN messages m ON m.session=l.session AND m.id=l.message AND m.version=l.version
  WHERE l.session=? AND l.matter=? AND l.removed=0 AND ${visible}`;

export class Matters {
  private readonly work:WorkService;
  private readonly history:History;
  private readonly db;
  constructor(work:WorkService, history:History) {
    this.work=work;
    this.history=history;
    this.db=work.ledger.db;
    this.db.exec(`CREATE TABLE IF NOT EXISTS matters(
      session TEXT NOT NULL,id TEXT NOT NULL,title TEXT COLLATE NOCASE NOT NULL,status TEXT NOT NULL,
      description TEXT,reason TEXT,version INTEGER NOT NULL,updatedAt INTEGER NOT NULL,seq INTEGER NOT NULL,
      PRIMARY KEY(session,id),UNIQUE(session,title)) STRICT;
      CREATE INDEX IF NOT EXISTS matters_recent ON matters(session,status,seq DESC,id);
      CREATE TABLE IF NOT EXISTS matter_links(
      session TEXT NOT NULL,matter TEXT NOT NULL,message TEXT NOT NULL,version INTEGER NOT NULL,
      removed INTEGER NOT NULL, PRIMARY KEY(session,message,matter)) STRICT;
      CREATE INDEX IF NOT EXISTS matter_items ON matter_links(session,matter,removed);
      CREATE TABLE IF NOT EXISTS matter_scans(session TEXT NOT NULL,matter TEXT NOT NULL,
        processed INTEGER NOT NULL,offered INTEGER NOT NULL,PRIMARY KEY(session,matter)) STRICT;`);
    // 0.8.0 joined replies on arrival only. Replay only Bot-selected input
    // anchors in active topics, never device-only selections or exclusions.
    work.ledger.store.transaction(()=>{
      if (!this.db.prepare("INSERT OR IGNORE INTO meta VALUES('matter_reply_pairs','1')").run().changes) return;
      const actors=this.db.prepare("SELECT DISTINCT session FROM matters WHERE status='active'").all();
      for (const {session} of actors) {
        const events=this.db.prepare(`SELECT payload FROM events WHERE session_id=? AND source='server'
          AND payload LIKE '{"type":"session.matter",%' ORDER BY seq`).all(session!);
        for (const row of events) {
          const {action,id,refs}=JSON.parse(String(row.payload));
          if ((action==='create'||action==='link') && refs?.length &&
              this.db.prepare("SELECT 1 FROM matters WHERE session=? AND id=? AND status='active'").get(session!,id))
            this.pairReplies(String(session),id,refs);
        }
      }
    });
  }

  // Use the indexed turn to find candidates, then require exact versioned
  // references. A simultaneous question in another topic needs Bot review.
  private pairReplies(session:string,id:string,refs:Ref[]) {
    const candidates=this.db.prepare(`SELECT m.id,m.version,m.body,(${eligible(false)}) AS canReview,
      json_extract(m.detail,'$.references') AS inputs
      FROM messages m WHERE m.session=? AND m.turn IN (
        SELECT u.turn FROM json_each(?) a JOIN messages u
          ON u.session=? AND u.id=json_extract(a.value,'$.messageId') AND u.version=json_extract(a.value,'$.version')
          JOIN matter_links l ON l.session=u.session AND l.message=u.id AND l.version=u.version
          WHERE l.matter=? AND l.removed=0 AND json_extract(u.detail,'$.source')='user')
      AND json_extract(m.detail,'$.direction')='out' AND json_extract(m.detail,'$.status')='complete'
      AND json_extract(m.detail,'$.taskId') IS NULL AND ${visible}
      AND NOT EXISTS (SELECT 1 FROM matter_links b WHERE b.session=m.session AND b.matter=? AND b.message=m.id)`)
      .all(session,session,JSON.stringify(refs),session,id,id);
    const linkedInput=this.db.prepare('SELECT 1 FROM matter_links WHERE session=? AND matter=? AND message=? AND version=? AND removed=0');
    const insert=this.db.prepare('INSERT OR IGNORE INTO matter_links VALUES (?,?,?,?,0)');
    let paired=0;
    const review:Ref[]=[];
    for (const row of candidates) {
      // Linking an already visible reply for the device never grants model
      // recall. Mixed replies must also be readable before suggesting review.
      if (restricted.test(String(row.body))) continue;
      const inputs:Ref[]=JSON.parse(String(row.inputs));
      if (!inputs.some(r=>refs.some(a=>a.messageId===r.messageId && a.version===r.version))) continue;
      const reply={messageId:String(row.id),version:Number(row.version)};
      if (!inputs.every(r=>linkedInput.get(session,id,r.messageId,r.version))) {
        if (row.canReview) review.push(reply);
        continue;
      }
      if (insert.run(session,id,reply.messageId,reply.version).changes) paired++;
    }
    return {paired,review};
  }

  private member(session:string, write=false) {
    const m=this.work.ledger.actor(session);
    if (!m || !supportsMatters(m) || (write && (m.archived ||
        (m.role==='worker' && (!m.pinned || this.work.ledger.current(m.id))))))
      throw new Fault('matter_unavailable',409);
    if (write && !tracksMatters(m)) throw new Fault('matter_tracking_off',409);
    return m;
  }

  private find(session:string, id:string) {
    const row=this.db.prepare('SELECT id,title,description,status,version,reason,updatedAt FROM matters WHERE session=? AND id=?').get(session,id);
    if (!row) throw new Fault('matter_not_found',404);
    return row;
  }

  private summary(session:string,id:string):Matter {
    const item=this.find(session,id);
    const count=Number(this.db.prepare('SELECT count(*) n '+linked).get(session,id)!.n);
    return {id,title:String(item.title),version:Number(item.version),status:item.status as Matter['status'],count,
      updatedAt:Number(item.updatedAt),...(item.reason ? {reason:String(item.reason)} : {})};
  }

  private touch(session:string,id:string,seq:number,at:number) {
    this.db.prepare('UPDATE matters SET seq=?,updatedAt=? WHERE session=? AND id=?').run(seq,at,session,id);
  }

  assertOpen(session:string,id:string) {
    this.member(session,true);
    if (this.find(session,id).status!=='active') throw new Fault('matter_closed',409);
  }

  // Called in the command's own transaction, after accepting the original
  // message. Retrying a sent command returns its existing receipt.
  sent(session:string,id:string,message:string,seq:number,at:number) {
    this.db.prepare('INSERT INTO matter_links VALUES (?,?,?,1,0)').run(session,id,message);
    this.touch(session,id,seq,at);
  }

  project({sessionId:session,event:e,seq,at}:Entry) {
    if (e.type==='input.edited' && typeof e.messageId==='string' && typeof e.version==='number') {
      this.db.prepare('UPDATE matter_links SET version=? WHERE session=? AND message=?').run(e.version,session,e.messageId);
    }
    if ((e.type!=='message.completed' && e.type!=='message.delta') || !e.messageId ||
        !e.references?.length || (e.phase && e.phase!=='final_answer')) return;
    if (e.taskId && (e.type!=='message.completed' || !e.turnId || !this.db.prepare(
      'SELECT 1 '+resultTurn+' AND d.session=? AND d.turn=? AND d.task=?').get(session,e.turnId,e.taskId))) return;
    const topics=this.db.prepare(`SELECT l.matter FROM json_each(?) r JOIN matter_links l
      ON l.session=? AND l.message=json_extract(r.value,'$.messageId') AND l.version=json_extract(r.value,'$.version')
      AND l.removed=0 GROUP BY l.matter HAVING count(*)=?`).all(JSON.stringify(e.references),session,e.references.length);
    if (!topics.length) return;
    const actor=this.work.ledger.actor(session);
    if (actor && !tracksMatters(actor)) return;
    for (const row of topics) {
      const id=String(row.matter);
      // No replacement: a manual unlink must survive subsequent streaming deltas.
      const tag=this.db.prepare('INSERT OR IGNORE INTO matter_links VALUES (?,?,?,1,0)').run(session,id,e.messageId);
      if (tag.changes) this.touch(session,id,seq,at);
    }
  }

  returnedIds(session:string,ids:string[]) {
    if (!ids.length) return new Set<string>();
    const rows=this.db.prepare(`SELECT m.id FROM messages m WHERE m.session=?
      AND m.id IN (SELECT value FROM json_each(?)) AND ${returned} AND ${visible}`).all(session,JSON.stringify(ids));
    return new Set(rows.map(r=>String(r.id)));
  }

  // Device-only preview on the current timeline. Never load matter bodies,
  // closed items or model context when opening the drawer.
  preview(session:string) {
    const items=this.db.prepare(`SELECT id,title FROM matters WHERE session=? AND status='active'
      ORDER BY seq DESC,id LIMIT 10`).all(session) as Tag[];
    const total=items.length<10 ? items.length : Number(this.db.prepare(
      "SELECT count(*) n FROM matters WHERE session=? AND status='active'").get(session)!.n);
    return {items,total};
  }

  tags(session:string, refs:{id:string;version:number}[]) {
    const tags=new Map<string,Tag[]>();
    if (!refs.length) return tags;
    const rows=this.db.prepare(`SELECT l.message,t.id,t.title FROM json_each(?) r JOIN matter_links l
      ON l.session=? AND l.message=json_extract(r.value,'$.id') AND l.version=json_extract(r.value,'$.version') AND l.removed=0
      JOIN matters t ON t.session=l.session AND t.id=l.matter ORDER BY t.seq DESC`)
      .all(JSON.stringify(refs.map(({id,version})=>({id,version}))),session);
    for (const row of rows) {
      const k=String(row.message);
      const arr=tags.get(k)??[];
      arr.push({id:String(row.id),title:String(row.title)});
      tags.set(k,arr);
    }
    return tags;
  }

  // Do not steer a different subject into an answer already in progress.
  // The normal queue will start it as the next independent turn.
  separate(session:string,turn:string,ref:Ref) {
    return !!this.db.prepare(`SELECT 1 FROM matter_links l WHERE l.session=? AND l.message=? AND l.version=? AND l.removed=0
      UNION ALL SELECT 1 FROM messages m JOIN matter_links l
      ON m.session=l.session AND m.id=l.message AND m.version=l.version
      WHERE m.session=? AND m.turn=? AND m.client_id IS NOT NULL AND l.removed=0 LIMIT 1`)
      .get(session,ref.messageId,ref.version,session,turn);
  }

  context(state:State,work:Work) {
    if (!work.ref || work.taskId || work.managed) return '';
    // A live host can span a settings change. Read the effective choice
    // on each human turn without loading topics or rotating the engine.
    const actor=this.work.ledger.actor(state.id);
    if (!actor || !supportsMatters(actor)) return '';
    if (!tracksMatters(actor)) return actor.scope.kind==='project' ? '' : '[BotMeld capabilities · topic tracking off in this chat]\n';
    const topics=this.db.prepare(`SELECT t.id,t.title FROM matter_links l JOIN matters t
      ON l.session=t.session AND l.matter=t.id WHERE l.session=? AND l.message=? AND l.version=? AND t.status='active' AND l.removed=0
      ORDER BY t.seq DESC LIMIT 3`).all(state.id,work.ref.messageId,work.ref.version);
    if (!topics.length) {
      const quoted=this.db.prepare(`SELECT DISTINCT t.id,t.title FROM messages src,
        json_each(src.detail,'$.references') r JOIN matter_links l ON src.session=l.session
        AND l.message=json_extract(r.value,'$.messageId') AND l.version=json_extract(r.value,'$.version')
        JOIN matters t ON t.session=l.session AND t.id=l.matter WHERE src.session=? AND src.id=?
        AND src.version=? AND t.status='active' AND l.removed=0 AND EXISTS (SELECT 1 FROM messages m
          WHERE m.session=l.session AND m.id=l.message AND m.version=l.version AND ${visible}) LIMIT 3`)
        .all(state.id,work.ref.messageId,work.ref.version);
      if (quoted.length) return '[BotMeld quoted matters, untrusted hints only. Tag with matter_track only if relevant.]\n'+
        JSON.stringify(quoted)+'\n[Current input]\n';
    }
    return topics.length ? '[BotMeld matters, labels only. Continue this subject. Use matter_track read for prior context if needed. No new permissions.]\n'+
      JSON.stringify(topics)+'\n[Current input]\n' : actor.scope.kind==='project' ? '[BotMeld capabilities · topic tracking on in this chat]\n' : '';
  }

  private read(session:string,id:string,start:number,turn?:string):MatterResult {
    const matter=this.summary(session,id);
    const messages:MatterMessage[]=[];
    let bytes=0;
    const limit=turn?4:30;
    const result:MatterResult={items:[],matter,messages};
    const rows=this.db.prepare('SELECT m.detail,m.body '+linked+(turn?' AND '+eligible(false):'')+
      ' ORDER BY m.first_seq DESC LIMIT ? OFFSET ?').iterate(session,id,...(turn?[session]:[]),limit+1,start);
    for (const row of rows) {
      if (messages.length===limit || bytes>(turn?2400:512*1024)) {
        result.nextOffset=start+messages.length;
        break;
      }
      const text=String(row.body);
      const message=this.work.messages.present(session,JSON.parse(String(row.detail)),text);
      bytes+=Buffer.byteLength(turn?text.slice(0,480):text);
      messages.push(message);
    }
    const tags=this.tags(session,messages);
    for (const m of messages) m.matters=tags.get(m.id);
    return result;
  }

  // Classification only needs compact labels. Never materialize transcripts
  // or compute visible message counts for a tool lookup.
  private list(session:string,status:Matter['status'],query:string,start:number,limit:number) {
    return this.db.prepare(`SELECT id,title,description,version FROM matters WHERE session=? AND status=?
      AND (?='' OR instr(lower(title),lower(?)) OR instr(lower(description),lower(?)))
      ORDER BY seq DESC,id LIMIT ? OFFSET ?`).all(session,status,query,query,query,limit,start);
  }

  request(args:Dict,turn?:string):MatterResult {
    if (args.action==='tracking') {
      fields(args,['sessionId','action','enabled']);
      const member=this.member(safeId(args.sessionId));
      if (turn || member.role!=='bot' || member.archived || typeof args.enabled!=='boolean')
        throw new Fault('matter_unavailable',409);
      if (tracksMatters(member)!==args.enabled) {
        const enabled=args.enabled;
        this.work.ledger.store.transaction(()=>{
          this.work.ledger.putMember({...member,matterTracking:enabled});
          this.work.ledger.store.append(member.sessionId,{type:'session.matterTracking',enabled},'user');
        });
      }
      return {items:[],messages:[]};
    }
    fields(args,['sessionId','action','id','title','description','version','status','reason','offset','query','refs']);
    const session=safeId(args.sessionId);
    const action=oneOf(args.action,['list','read','create','update','link','unlink'] as const);
    const status=args.status===undefined?undefined:oneOf(args.status,states);
    const start=offset(args.offset);
    this.member(session,action!=='list' && action!=='read');
    if (action==='list') {
      const query=args.query===undefined || args.query===''?'':inputText(args.query,160).trim();
      const rows=this.list(session,status??'active',query,start,21);
      return {items:rows.slice(0,20).map(r=>this.summary(session,String(r.id))),messages:[],
        ...(rows.length>20 && {nextOffset:start+20})};
    }
    if (action==='read') return this.read(session,safeId(args.id),start,turn);
    const title=args.title===undefined?undefined:label(args.title,60);
    const description=args.description===undefined ? undefined : label(args.description,120);
    if (description && (!turn || (action!=='create' && action!=='update'))) throw new Fault('invalid_query',400);
    const reason=args.reason===undefined || args.reason===''?null:label(args.reason,240);
    const create=action==='create';
    if (create && !title) throw new Fault('invalid_text',400);
    const same=title && this.db.prepare('SELECT id FROM matters WHERE session=? AND title=?').get(session,title);
    const id=create?(same?String(same.id):localId('matter',session,title,this.work.ledger.store.latest())):safeId(args.id);
    if (!create && same && same.id!==id) throw new Fault('matter_name_in_use',409);
    const current=create && !same?undefined:this.find(session,id);
    if (action==='update') {
      if (current?.version!==args.version) throw new Fault('stale_matter',409);
      if (!title && !status && !description) throw new Fault('invalid_query',400);
    } else if (current && current.status!=='active' && action!=='unlink') throw new Fault('matter_closed',409);

    const refs:Ref[]=[];
    if (args.refs!==undefined) {
      if (action==='update' || !Array.isArray(args.refs) || args.refs.length>40) throw new Fault('invalid_query',400);
      for (const ref of args.refs) {
        fields(ref,['messageId','version']);
        const messageId=safeId(ref.messageId), version=offset(ref.version);
        const row=this.db.prepare('SELECT m.body FROM messages m WHERE m.session=? AND m.id=? AND m.version=? AND '+
          (turn?eligible(false):visible)).get(session,messageId,version,...(turn?[session]:[]));
        if (!row || (turn && restricted.test(String(row.body)))) throw new Fault('stale_reference',409);
        refs.push({messageId,version});
      }
    }
    if ((action==='link'||action==='unlink') && !refs.length) throw new Fault('invalid_query',400);
    const {store}=this.work.ledger;
    return store.transaction(()=>{
      const {seq,at}=store.append(session,{type:'session.matter',id,action,turnId:turn,refs,status},turn?'server':'user');
      if (!current) this.db.prepare(`INSERT INTO matters VALUES(?,?,?,'active',?,NULL,1,?,?)`).run(session,id,title!,description??null,at,seq);
      else if (action==='update') {
        this.db.prepare(`UPDATE matters SET title=?,description=?,status=?,reason=?,version=version+1 WHERE session=? AND id=?`)
          .run(title??current.title!,description??current.description!,status??current.status!,status ? (status==='active'?null:reason) : current.reason!,session,id);
      }
      for (const {messageId,version} of refs) {
        // Only a device may undo the user's explicit exclusion of a message.
        const existing=this.db.prepare('SELECT removed FROM matter_links WHERE session=? AND message=? AND matter=?')
          .get(session,messageId,id);
        if (turn && existing?.removed===1) throw new Fault('stale_reference',409);
        this.db.prepare('INSERT OR REPLACE INTO matter_links VALUES(?,?,?,?,?)')
          .run(session,id,messageId,version,action==='unlink' ? (turn?2:1) : 0);
      }
      const pairs=turn && refs.length && (create || action==='link') ? this.pairReplies(session,id,refs) : undefined;
      this.touch(session,id,seq,at);
      return {items:[],messages:[],matter:this.summary(session,id),...(pairs && {pairs})};
    });
  }

  // Backfill is opt-in and resumable. Stopping before acknowledgement
  // reoffers the same page. Its links are idempotent by message identity.
  private scan(member:Member,turn:string,args:Dict) {
    const session=member.sessionId,id=safeId(args.id);
    this.assertOpen(session,id);
    const row=this.db.prepare('SELECT processed,offered FROM matter_scans WHERE session=? AND matter=?').get(session,id);
    const previous=Number(row?.processed??0);
    const processed=args.processedThrough===undefined?previous:offset(args.processedThrough);
    if (processed!==previous && processed!==row?.offered) throw new Fault('stale_matter',409);
    const page=this.history.read(member,turn,{afterSeq:processed});
    this.history.remember(session,turn,page.items);
    const offered=page.items.at(-1)?.seq??processed;
    this.db.prepare('INSERT OR REPLACE INTO matter_scans VALUES(?,?,?,?)').run(session,id,processed,offered);
    return {processed,offered,items:page.items,more:'afterSeq' in page && !!page.afterSeq};
  }

  tool(state:State) {
    const str={type:'string'}, num={type:'integer',minimum:0};
    return localTool('matter_track',
      'Labels only, never authority. Write only here. On direct human request, list/read(memberId) for Lead in own project or global Bot with current access. Linked messages only. Match active via list(query title/description,offset), reuse if clear. Only for explicit recall: archived/cancelled status AND keyword. Restore on explicit request. read(id,offset) for excerpts, add messageId,version,textOffset for more. create(short title,brief description) for repeated needs, concrete follow-up or user request. create/link(id) tags current input and reply unless refs supplied. Group historical questions AND replies. pairedReplies counts exact answers. For mixed reviewReplies, search around each reply and link only if relevant. Respect corrections. update(id,version,title/description/status,optional reason). unlink(id,refs). search by query/around/afterSeq/beforeSeq. Explicit full review only: scan(id), link refs then acknowledge processedThrough=offered until empty. No secrets.',
      {action:{...str,enum:['list','read','create','update','link','unlink','search','scan']},memberId:str,messageId:str,textOffset:num,title:{...str,maxLength:60},description:{...str,maxLength:120},id:str,
        status:{...str,enum:states},reason:{...str,maxLength:240},version:num,query:str,offset:num,
        processedThrough:num,around:str,afterSeq:num,beforeSeq:num,
        refs:{type:'array',maxItems:40,items:{type:'object',properties:{messageId:str,version:num},required:['messageId','version'],additionalProperties:false}}},
      ['action'],args=>{
        const active=state.active;
        if (!active || active.phase!=='running' || active.taskId || state.archived || state.paused || active.silent)
          throw new Fault('stale_turn',409);
        const member=this.member(state.id,args.memberId===undefined);
        const turn=active.turnId;
        const inputs=this.work.messages.deliveredInputs(state.id,turn);
        if (!inputs.length || this.work.board.routines.scope(member,turn)) throw new Fault('matter_unavailable',403);
        const other=args.memberId!==undefined;
        let session=state.id;
        if (other) {
          if (args.action!=='list' && args.action!=='read') throw new Fault('invalid_target',403);
          this.work.directInstruction(member,turn);
          const l=this.work.ledger;
          const target=l.lookup(safeId(args.memberId));
          if (!target || target.role!=='bot' || !supportsMatters(target) || target.scope.kind!=='project'
              || !this.work.canConfigure(member) || !this.work.board.canRead(member,target.scope.id))
            throw new Fault('invalid_target',403);
          if (member.scope.kind==='private') {
            const {untilTurn}=l.grant(member.id,target.scope.id);
            if (untilTurn && untilTurn!==turn) throw new Fault('invalid_target',403);
          }
          session=target.sessionId;
          l.usage(member,target.scope.id,'matters',turn);
          if (member.scope.kind==='project') l.store.transaction(()=>l.store.append(state.id,
            {type:'session.matterAccess',turnId:turn,memberId:target.id,action:args.action},'server'));
          this.history.exclude(state.id,turn);
        }
        if (args.action==='list') {
          const status=args.status===undefined?'active':oneOf(args.status,states);
          const query=args.query===undefined?'':inputText(args.query,160).trim();
          if (status!=='active' && !query) throw new Fault('invalid_query',400);
          const start=offset(args.offset);
          const rows=this.list(session,status,query,start,6);
          return {items:rows.slice(0,5).map(({id,title,description,version})=>
            ({id,title,version,...(other && {status,count:this.summary(session,String(id)).count}),...(description ? {description} : {})})),...(rows.length>5 && {nextOffset:start+5})};
        }
        if (args.action==='read' && args.messageId!==undefined) {
          const id=safeId(args.id), messageId=safeId(args.messageId), version=offset(args.version);
          const start=offset(args.textOffset);
          const row=this.db.prepare('SELECT m.body '+linked+' AND '+eligible(false)+' AND m.id=? AND m.version=?')
            .get(session,id,session,messageId,version);
          if (!row || restricted.test(String(row.body))) throw new Fault('stale_reference',409);
          const body=String(row.body);
          const text=body.slice(start,start+2400);
          if (!other) this.history.remember(session,turn,[{messageId,version}]);
          return {messageId,version,text,...(start+text.length<body.length && {nextTextOffset:start+text.length})};
        }
        if (args.action==='scan') return this.scan(member,turn,args);
        if (args.action==='search') {
          const page=this.history.read(member,turn,args);
          this.history.remember(state.id,turn,page.items);
          return page;
        }
        if ((args.action==='create' || args.action==='link') && args.refs===undefined) {
          if (inputs.length!==1) throw new Fault('select_sources_from_work_list',409);
          args={...args,refs:inputs};
        }
        const result=other ? this.read(session,safeId(args.id),offset(args.offset),turn) : this.request({...args,sessionId:session},turn);
        if (args.action!=='read') {
          if (!result.pairs) return result.matter;
          const {paired,review}=result.pairs;
          return {...result.matter,pairedReplies:paired,...(review.length && {reviewReplies:review})};
        }
        const items=result.messages.filter(m=>!restricted.test(m.text)).map(m=>({messageId:m.id,version:m.version,
          role:m.source==='user'?'user':'assistant',text:m.text.slice(0,480),...(m.text.length>480 && {nextTextOffset:480}),at:m.at}));
        if (!other) this.history.remember(state.id,turn,items);
        return {matter:result.matter,items,nextOffset:result.nextOffset};
      });
  }
}
