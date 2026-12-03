// The outage-and-recovery timeline the figure plays, in seconds of lab time.
// Measured in this lab (README, 2026-12-03): with the active pod's site stopped, the Postgres
// HA lock runs out after about 15 s and writes through the load balancer work again at about
// 19 s. The load balancer checks every 2 s and needs 2 results in a row to change its mind
// (inter 2s, fall 2, rise 2). The recovery and fail-back times are illustrative: the README
// doesn't time them.
// This file is also inlined into the page, so it stays plain functions with no imports.

export const LOOP = 60;
export const LOCK_TTL = 15;
export const CHECK = 4; // 2 checks, 2 s apart
export const EV = {
  down: 6, // ./lab.sh site down a
  lbDownA: 10, // two failed checks: HAProxy marks site a down
  lock: 21, // the lock row runs out; a site b standby takes it
  lbUpB: 25, // two good checks: site b is up, writes work again
  up: 32, // ./lab.sh site up a
  pods: [37, 40, 43], // the StatefulSet starts the pods one after another; each unseals as a standby
  readerA: 45, // site a's reader logs in again
  stepDown: 50, // bao operator step-down, until the lock lands on site a
  lbSwap: 54, // two checks each way: site b down, site a up
};
export const STOPS = [0, EV.down, EV.lbDownA, EV.lock, EV.lbUpB, EV.up, EV.pods[0], EV.readerA, EV.stepDown, EV.lbSwap];
export const PODS = ["a0", "a1", "a2", "b0", "b1", "b2"];

// Who holds the lock, and whether it is alive to renew it.
export function holderAt(t) {
  if (t < EV.lock) return "a0";
  if (t < EV.stepDown) return "b1";
  return "a0";
}

export function stateAt(t) {
  t = ((t % LOOP) + LOOP) % LOOP;
  const siteUp = { a: t < EV.down || t >= EV.up, b: true };
  const pod = {};
  for (const id of PODS) {
    const site = id[0];
    const i = Number(id[1]);
    let s = "standby";
    if (!siteUp[site]) s = "off";
    else if (site === "a" && t >= EV.up && t < EV.pods[i]) s = "starting";
    pod[id] = s;
  }
  const holder = holderAt(t);
  const holderAlive = pod[holder] !== "off";
  if (holderAlive) pod[holder] = "active";
  // Lease left on the lock row: renewed while the holder lives, running out once it's gone.
  const lease = holderAlive ? LOCK_TTL : Math.max(0, LOCK_TTL - (t - EV.down));
  const lb = {
    a: t < EV.lbDownA || t >= EV.lbSwap,
    b: t >= EV.lbUpB && t < EV.lbSwap,
  };
  const target = lb.a ? "a" : lb.b ? "b" : null; // primary first, then backup
  let writes = "ok";
  if (t >= EV.down && t < EV.lbDownA) writes = "timeout";
  else if (t >= EV.lbDownA && t < EV.lbUpB) writes = "503";
  else if (t >= EV.stepDown && t < EV.lbSwap) writes = "error";
  const readOk = writes === "ok";
  const reader = {
    a: !siteUp.a ? "off" : t >= EV.up && t < EV.readerA ? "starting" : readOk ? "ok" : "fail",
    b: readOk ? "ok" : "fail",
  };
  return { t, siteUp, pod, holder, holderAlive, lease, lb, target, writes, reader, phase: phaseAt(t) };
}

export function phaseAt(t) {
  if (t < EV.down) return "Normal: site a holds the lock (a/openbao-0); HAProxy sends every request to site a.";
  if (t < EV.lbDownA) return "Site a goes down. The lock row still names a/openbao-0, and HAProxy still sends requests there: they time out.";
  if (t < EV.lock) return "HAProxy has marked site a down and has no healthy site: 503. Site b's standbys wait for the lock row to run out.";
  if (t < EV.lbUpB) return "The lock ran out after 15 s. b/openbao-1 takes it and becomes active; HAProxy needs two good checks before it sends traffic.";
  if (t < EV.up) return "HAProxy sends traffic to site b, its backup. Writes work again, 19 s after the outage.";
  if (t < EV.readerA) return "Site a comes back. Its pods start one after another, unseal from Postgres and wait as standbys. Site b stays active.";
  if (t < EV.stepDown) return "Site a's reader logs in again and reads through HAProxy, which still sends to site b.";
  if (t < EV.lbSwap) return "Fail-back: bao operator step-down until the lock lands on a/openbao-0. For two checks HAProxy still sends to site b: errors.";
  return "Back to normal: HAProxy sees site a pass again and sends traffic there.";
}

export function readoutAt(t) {
  const s = stateAt(t);
  const holder = `${s.holder[0]}/openbao-${s.holder[1]}`;
  const lock = s.holderAlive ? `active ${holder}` : `lock ${s.lease.toFixed(0)} s left`;
  return `t ${String(Math.floor(s.t)).padStart(2, "0")} s · ${lock} · lb → ${s.target ? "site " + s.target : "none"} · writes ${s.writes}`;
}
