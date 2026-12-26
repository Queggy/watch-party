// Run: ./tests/run_unit.sh
load('extension/core.js');
const { Room, correction, cleanText, cleanCode, newCode, uniqueName, Clock } = WP;
let failed = 0, count = 0;
function test(name, fn) {
  count++;
  try { fn(); } catch (e) { failed++; print('FAIL ' + name + ': ' + e.message); }
}
function eq(a, b) {
  const x = JSON.stringify(a), y = JSON.stringify(b);
  if (x !== y) throw new Error('got ' + x + ', wanted ' + y);
}

test('position moves only while running', () => {
  const r = new Room(0);
  eq(r.position(5000), 0);
  r.act('play', 0, 5000);
  eq(r.position(8000), 3);
  r.act('pause', 3, 8000);
  eq(r.position(99000), 3);
});
test('seek keeps the party playing', () => {
  const r = new Room(0);
  r.act('play', 0, 0);
  r.act('seek', 100, 1000);
  eq(r.position(2000), 101);
  eq(r.running, true);
});
test('a lagging friend pressing play or pause does not drag everyone back', () => {
  const r = new Room(0);
  r.load(600, true, 0);
  r.act('play', 0, 0);
  eq(r.position(0), 600);
  r.act('pause', 2, 10000);
  eq(r.position(10000), 610);
});
test('pause adopts the exact spot when close', () => {
  const r = new Room(0);
  r.load(600, false, 0);
  r.act('pause', 609.5, 10000);
  eq(r.position(10000), 609.5);
});
test('rejects bad actions', () => {
  const r = new Room(0);
  eq(r.act('seek', NaN, 0), false);
  eq(r.act('seek', -4, 0), false);
  eq(r.act('seek', '9', 0), false);
  eq(r.act('explode', 1, 0), false);
  eq(r.position(0), 0);
});
test('a stall holds everyone and resumes where it stopped', () => {
  const r = new Room(0);
  r.act('play', 0, 0);
  r.stall('sam', true, 4000);
  eq([r.running, r.held, r.position(9000)], [false, true, 4]);
  r.stall('jo', true, 5000);
  r.stall('sam', false, 6000);
  eq(r.held, true);
  r.stall('jo', false, 10000);
  eq([r.running, r.position(11000)], [true, 5]);
});
test('a stall while paused does not start playback when it clears', () => {
  const r = new Room(0);
  r.stall('sam', true, 0);
  eq(r.held, false);
  r.stall('sam', false, 1000);
  eq(r.running, false);
});
test('a stall longer than 30s is skipped until it clears', () => {
  const r = new Room(0);
  r.act('play', 0, 0);
  r.stall('sam', true, 1000);
  eq(r.expire(20000), []);
  eq(r.expire(31001), ['sam']);
  eq([r.running, r.position(32001)], [true, 2]);
  eq(r.stall('sam', true, 33000), false);
  r.stall('sam', false, 34000);
  eq(r.stall('sam', true, 35000), true);
});
test('leaving clears a stall', () => {
  const r = new Room(0);
  r.act('play', 0, 0);
  r.stall('sam', true, 1000);
  r.remove('sam', 5000);
  eq([r.running, r.position(6000)], [true, 2]);
});
test('corrections: jump when far, nudge when near, leave alone when close', () => {
  eq(correction(10, 20, true), { seek: 20, rate: 1 });
  eq(correction(10, 10.05, true), { seek: null, rate: 1 });
  const c = correction(10, 11, true);
  eq([c.seek, c.rate > 1 && c.rate <= 1.08], [null, true]);
  const d = correction(11, 10, true);
  eq([d.seek, d.rate < 1 && d.rate >= 0.92], [null, true]);
  eq(correction(10, 10.6, false), { seek: 10.6, rate: 1 });
  eq(correction(10, 10.1, false), { seek: null, rate: 1 });
});
test('clock uses the fastest round trip', () => {
  const c = new Clock();
  c.sample(1000, 6100, 1200);  // 200ms trip, offset 5000
  c.sample(2000, 7900, 3000);  // 1000ms trip, misleading
  eq(c.offset, 5000);
});
test('codes and text are cleaned', () => {
  eq(cleanCode(' k7px-2mqd '), 'K7PX2MQD');
  eq(cleanCode('K7PX'), null);
  eq(cleanCode('K7PX2MQ!'), null);
  eq(cleanCode(newCode()).length, 8);
  eq(cleanText('  hi\n there\u0000 ', 20), 'hi there');
  eq(cleanText('abcdef', 3), 'abc');
  eq(cleanText({}, 3), '');
  eq(uniqueName('Sam', ['Sam', 'Sam 2']), 'Sam 3');
});
print((count - failed) + '/' + count + ' passed');
if (failed) quit(1);
