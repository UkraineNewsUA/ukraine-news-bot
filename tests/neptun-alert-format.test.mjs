import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const code = await readFile(new URL('../api/neptun-alerts.js', import.meta.url), 'utf8');
const { transition } = await import('data:text/javascript;base64,' + Buffer.from(code + '\nexport { transition };').toString('base64'));
const inactive = {city:false,region:false,notifiedTypes:{city:[],region:[]}};
const blank = {city:[],region:[]};
const source = /<a href="https:\/\/neptun\.in\.ua\/">NEPTUN<\/a>/;
test('unclassified city onset immediately gets short message', () => {
  const r = transition(inactive,{city:true,region:false},null);
  assert.match(r.message,/⚠️ <b>Повітряна тривога — Київ!<\/b>/);
  assert.match(r.message,/Негайно прямуйте в укриття/);
  assert.match(r.message,source);
  assert.match(r.message,/не замінює офіційні сигнали/);
  assert.doesNotMatch(r.message,/Орієнтуйтеся/);
  assert.doesNotMatch(r.message,/тип загрози|не уточнено|УВАГА!/i);
  assert.deepEqual(r.next,{city:true,region:false,notifiedTypes:blank});
});
test('regional onset remains distinct from city and both are bold', () => {
  const r = transition(inactive,{city:false,region:true},blank);
  assert.match(r.message,/Повітряна тривога — Київська область!/);
  assert.doesNotMatch(r.message,/Повітряна тривога — Київ!/);
  const s = transition(r.next,{city:true,region:true},blank);
  assert.match(s.message,/Повітряна тривога — Київ!/);
  assert.doesNotMatch(s.message,/Повітряна тривога — Київська область!/);
});
test('later confirmed general category is added exactly once', () => {
  const a = transition(inactive,{city:true,region:false},blank);
  const b = transition(a.next,{city:true,region:false},{city:['uav'],region:[]});
  assert.match(b.message,/🟡 Загроза БпЛА — Київ/);
  assert.equal(transition(b.next,{city:true,region:false},{city:['uav'],region:[]}).message,null);
  const loss = transition(b.next,{city:true,region:false},null);
  assert.equal(loss.message,null);
  assert.equal(transition(loss.next,{city:true,region:false},{city:['uav'],region:[]}).message,null);
});
test('verified category already known at onset is not delayed', () => {
  const r = transition(inactive,{city:true,region:false},{city:['ballistic'],region:[]});
  assert.match(r.message,/🔴 Балістична загроза — Київ/);
  assert.match(r.message,/Повітряна тривога!/);
});
test('official all-clear resets type for next distinct alert', () => {
  const a = transition(inactive,{city:true,region:false},{city:['uav'],region:[]});
  const b = transition(a.next,{city:false,region:false},blank);
  assert.match(b.message,/🟢 <b>Відбій повітряної тривоги — Київ/);
  assert.doesNotMatch(b.message,/укритт/);
  assert.match(b.message,source);
  const c = transition(b.next,{city:true,region:false},{city:['uav'],region:[]});
  assert.match(c.message,/🟡 Загроза БпЛА/);
});
test('category other than requested yellow/red remains distinctly labelled', () => {
  const r = transition(inactive,{city:true,region:false},{city:['missile'],region:[]});
  assert.match(r.message,/⚠️ Ракетна загроза/);
  assert.doesNotMatch(r.message,/🔴|🟡/);
});

test('simultaneous verified all-clear is one combined line', () => {
  const r = transition({city:true,region:true,notifiedTypes:blank},{city:false,region:false},blank);
  assert.match(r.message,/🟢 <b>Відбій повітряної тривоги — Київ та область!<\/b>/);
  assert.equal((r.message.match(/Відбій повітряної тривоги/g) || []).length,1);
  assert.doesNotMatch(r.message,/укритт/);
  assert.deepEqual(r.next,inactive);
});
test('staggered all-clears remain independent with no false combined all-clear', () => {
  const start = {city:true,region:true,notifiedTypes:blank};
  const first = transition(start,{city:false,region:true},blank);
  assert.match(first.message,/Відбій повітряної тривоги — Київ\./);
  assert.doesNotMatch(first.message,/Київ та область|Відбій повітряної тривоги — Київська область/);
  assert.equal(first.next.region,true);
  const second = transition(first.next,{city:false,region:false},blank);
  assert.match(second.message,/Відбій повітряної тривоги — Київська область\./);
  assert.doesNotMatch(second.message,/Київ та область/);
  assert.deepEqual(second.next,inactive);
});
test('clear region while city stays active does not announce city all-clear', () => {
  const r = transition({city:true,region:true,notifiedTypes:blank},{city:true,region:false},blank);
  assert.match(r.message,/Відбій повітряної тривоги — Київська область\./);
  assert.doesNotMatch(r.message,/Київ та область|Відбій повітряної тривоги — Київ\./);
  assert.equal(r.next.city,true);
});

test('partial city all-clear scopes shelter instruction to active region', () => {
  const r = transition({city:true,region:true,notifiedTypes:blank},{city:false,region:true},blank);
  assert.match(r.message,/Відбій повітряної тривоги — Київ\./);
  assert.match(r.message,/У Київській області тривога триває — залишайтеся в укритті\./);
  assert.doesNotMatch(r.message,/\nНегайно прямуйте в укриття\./);
});
test('partial regional all-clear scopes shelter instruction to active city', () => {
  const r = transition({city:true,region:true,notifiedTypes:blank},{city:true,region:false},blank);
  assert.match(r.message,/Відбій повітряної тривоги — Київська область\./);
  assert.match(r.message,/У Києві тривога триває — залишайтеся в укритті\./);
  assert.doesNotMatch(r.message,/\nНегайно прямуйте в укриття\./);
});
test('mixed onset and clear names the remaining active zone', () => {
  const r = transition({city:true,region:false,notifiedTypes:blank},{city:false,region:true},blank);
  assert.match(r.message,/Відбій повітряної тривоги — Київ\./);
  assert.match(r.message,/Повітряна тривога — Київська область!/);
  assert.match(r.message,/У Київській області тривога триває — прямуйте в укриття\./);
  assert.doesNotMatch(r.message,/\nНегайно прямуйте в укриття\./);
});

test('new city onset during regional clear uses go-to-shelter wording', () => {
  const r = transition({city:false,region:true,notifiedTypes:blank},{city:true,region:false},blank);
  assert.match(r.message,/У Києві тривога триває — прямуйте в укриття\./);
  assert.doesNotMatch(r.message,/залишайтеся/);
});
test('second all-clear after partial all-clear has no shelter instruction', () => {
  const r = transition({city:false,region:true,notifiedTypes:blank},{city:false,region:false},blank);
  assert.match(r.message,/Відбій повітряної тривоги/);
  assert.doesNotMatch(r.message,/укритт/);
});
