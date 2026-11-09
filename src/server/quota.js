import { promises as fs } from 'node:fs';
import path from 'node:path';

/**
 * 하루 N회 무료 쿼터. 파일 기반 + 프로세스 내 직렬화.
 * reserve() 는 날짜·클라이언트가 고정된 토큰을 돌려주고, release(token) 은 그 토큰이 가리키는
 * 날짜의 예약만 정확히 한 번 반환한다(자정 경계/중복 호출에도 다른 예약을 취소하지 않음).
 * 한계(로컬 개발용): 식별자가 쿠키라 우회 가능. 실서비스는 로그인 계정 필요.
 */
export function createQuota({ file, limit, now = () => new Date(), tz = 'Asia/Seoul' }) {
  let chain = Promise.resolve();
  const lock = (fn) => { const r = chain.then(fn); chain = r.catch(() => {}); return r; };
  const day = () => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(now());
  const load = async () => { try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch { return { counts: {}, open: {} }; } };
  const save = async (d) => { // 임시 파일에 쓴 뒤 이름 변경 — 쓰는 도중 실패해도 기존 한도 기록이 깨지지 않는다
    await fs.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    try { await fs.writeFile(tmp, JSON.stringify(d)); await fs.rename(tmp, file); } catch (e) { await fs.rm(tmp, { force: true }); throw e; }
  };
  let seq = 0;

  return {
    reserve: (clientId) => lock(async () => {
      const d = await load(); d.counts ??= {}; d.open ??= {};
      const key = `${day()}:${clientId}`, used = d.counts[key] || 0;
      if (used >= limit) return { ok: false, used, limit };
      d.counts[key] = used + 1;
      const token = `${Date.now().toString(36)}-${(seq++).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      d.open[token] = key;
      await save(d);
      return { ok: true, used: used + 1, limit, token };
    }),
    /** 변환 성공 확정 (예약 토큰 소멸, 카운트 유지) */
    commit: (token) => lock(async () => { const d = await load(); if (d.open?.[token]) { delete d.open[token]; await save(d); } }),
    /** 실패/비음악: 토큰이 가리키는 날짜의 예약 1건 반환. 이미 처리된 토큰이면 무시(exactly-once). */
    release: (token) => lock(async () => {
      const d = await load(); const key = d.open?.[token];
      if (!key) return false;
      delete d.open[token]; if (d.counts[key] > 0) d.counts[key] -= 1;
      await save(d); return true;
    }),
    status: (clientId) => lock(async () => {
      const d = await load(); const used = d.counts?.[`${day()}:${clientId}`] || 0;
      return { used, limit, remaining: Math.max(0, limit - used) };
    }),
  };
}
