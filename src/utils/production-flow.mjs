// Isolate each Arabic unit within the Western-number sequence.
const durationUnit = (value, unit, arabic) => `${value} ${arabic?`\u2067${unit}\u2069`:unit}`;

/** Presentation only: whole elapsed minutes; timestamps and calculations stay unchanged. */
export function formatDuration(minutes, locale = "en", signed = false) {
  const numeric = Number(minutes);
  const value = Number.isFinite(numeric) ? numeric : 0;
  const total = Math.floor(signed ? Math.abs(value) : Math.max(0, value));
  const days = Math.floor(total / 1440);
  const hours = Math.floor(total % 1440 / 60);
  const rest = total % 60;
  const arabic = locale === "ar";
  const units = arabic ? ["ي", "س", "د"] : ["d", "h", "min"];
  const parts = [];
  if (days) parts.push(durationUnit(days,units[0],arabic));
  if (hours) parts.push(durationUnit(hours,units[1],arabic));
  if (rest || !parts.length) parts.push(durationUnit(rest,units[2],arabic));
  const text = `${signed && total ? value < 0 ? "-" : "+" : ""}${parts.join(" ")}`;
  return arabic?`\u2066${text}\u2069`:text;
}

/** Format decimal seconds for display without rounding a fractional remainder. */
export function formatChangeoverDuration(seconds, locale = "en", fullUnits = false) {
  const value = /^(\d+)(?:\.(\d+))?$/.exec(String(seconds));
  if (!value) return null;
  const whole = BigInt(value[1]);
  const hours = whole / 3600n;
  const minutes = whole / 60n % 60n;
  const remainder = whole % 60n;
  const fraction = (value[2] || "").replace(/0+$/, "");
  const arabic = locale === "ar";
  const parts = [];
  const second = String(remainder)+(fraction?"."+fraction:"");
  const label = (amount, units) => {
    const [enShort,enSingular,enPlural,arShort,arFull] = units;
    if (arabic) return fullUnits ? arFull : arShort;
    return fullUnits ? String(amount)==="1" ? enSingular : enPlural : enShort;
  };
  if (hours) parts.push(durationUnit(hours,label(hours,["h","hour","hours","س","ساعة"]),arabic));
  if (minutes) parts.push(durationUnit(minutes,label(minutes,["min","minute","minutes","د","دقيقة"]),arabic));
  if (remainder || fraction || !parts.length)
    parts.push(durationUnit(second,label(second,["s","second","seconds","ث","ثانية"]),arabic));
  return arabic?`\u2066${parts.join(" ")}\u2069`:parts.join(" ");
}
/** Saved rank first; immutable identity resolves legacy tied ranks, never state/read order. */
export function machineSequence(a,b){
  const rank=c=>Number.isFinite(Number(c.position))?Number(c.position):0;
  return rank(a)-rank(b)||(String(a.id)<String(b.id)?-1:String(a.id)>String(b.id)?1:0);
}
/** A sequence describes downstream dependency, never a replacement for the machine's actual state. */
export function evaluateFlow(centers, stops, transfers, now = Date.now()) {
  /** @type {Record<string,{state:string,source:string|null,homeState?:string}>} */
  const result = {};
  const active = centers.filter((c) => !c.archived).map(c => {
    const stop = stops.find(d => d.work_center_id === c.id && !d.ended_at);
    // Existing immutable downtime context owns an open stop's impact. Do not
    // silently reprice it after later role/configuration edits.
    if (typeof stop?.blocking_at_start !== "boolean") return c;
    return {...c, dependency_mode:stop.blocking_at_start
      ? Number(stop.buffer_minutes_at_start)>0 ? "buffer" : "blocking" : "non_blocking",
      impact_scope:stop.impact_scope_at_start || c.impact_scope,
      buffer_minutes:stop.buffer_minutes_at_start || 0};
  });
  for (const c of active) result[c.id] = { state: "clear", source: null };
  const byId = new Map(active.map((c) => [String(c.id), c]));
  // An open cross-line transfer assigns its alternative away from its home
  // route. Its physical status still serves the borrowing line.
  const borrowedAway = new Map();
  for (const transfer of transfers.filter((x) => !x.ended_at)) {
    const original = byId.get(String(transfer.original_id));
    const alternative = byId.get(String(transfer.alternative_id));
    if (
      original?.line_id && alternative?.line_id &&
      String(original.line_id) !== String(alternative.line_id)
    ) borrowedAway.set(String(alternative.id), transfer);
  }
  const blocksHome = (c) =>
    ["blocking", "buffer"].includes(c.dependency_mode) &&
    c.impact_scope !== "none";
  const stopped = active.filter(
    (c) =>
      ["stopped", "setup", "offline"].includes(c.status) &&
      blocksHome(c) && !borrowedAway.has(String(c.id)),
  );
  const assignedAway = active.filter((c) => borrowedAway.has(String(c.id)) && blocksHome(c));
  const roots = [...stopped, ...assignedAway];
  const unresolved = new Set();
  const candidates = [];
  for (const c of roots) {
    const transferAway = borrowedAway.get(String(c.id));
    const stop = transferAway
      ? null
      : stops.find((d) => d.work_center_id === c.id && !d.ended_at);
    const impactStartedAt = transferAway?.created_at || stop?.started_at;
    const buffered =
      c.dependency_mode === "buffer" &&
      impactStartedAt &&
      now < Date.parse(impactStartedAt) + Number(c.buffer_minutes) * 60000;
    if (transferAway) {
      if (buffered) result[c.id].homeState = "bufferActive";
      else unresolved.add(c.id);
      continue;
    }
    const transfer = transfers.find(
      (x) => x.original_id === c.id && !x.ended_at,
    );
    const alternative =
      transfer && active.find((x) => x.id === transfer.alternative_id);
    if (buffered) result[c.id] = { state: "bufferActive", source: c.id };
    else if (alternative?.status === "running") {
      result[c.id] = { state: "transferred", source: c.id };
      candidates.push({ original: c, alternative });
    } else unresolved.add(c.id);
  }
  const propagate = () => {
    for (const c of roots.filter((x) => unresolved.has(x.id))) {
      if (borrowedAway.has(String(c.id))) result[c.id].homeState = "blocked";
      else result[c.id] = { state: "blocked", source: c.id };
      if (!c.line_id) continue;
      for (const peer of active.filter((x) => x.line_id === c.line_id)) {
        if (borrowedAway.has(String(peer.id))) continue;
        const downstream =
          Number(peer.position) > Number(c.position) &&
          peer.dependency_mode !== "independent";
        if (c.impact_scope === "whole_line" || downstream)
          result[peer.id] = { state: "blocked", source: c.id };
      }
    }
  };
  // A running alternative cannot relieve a bottleneck if its own production flow is blocked.
  for (let pass = 0; pass <= candidates.length; pass++) {
    propagate();
    let changed = false;
    for (const candidate of candidates)
      if (
        result[candidate.alternative.id].state === "blocked" &&
        !unresolved.has(candidate.original.id)
      ) {
        unresolved.add(candidate.original.id);
        changed = true;
      }
    if (!changed) break;
  }
  return result;
}

/** Operating members of the actual production line at a captured instant. */
export function operatingLineMembers(line, job, centers, transfers, flow, at) {
  if (!line || line.archived || line.paused_at && Date.parse(line.paused_at) <= at) return [];
  const members = centers.filter(c => c.line_id === line.id && !c.archived && c.dependency_mode !== 'independent');
  const state = c => flow[c.id]?.homeState || flow[c.id]?.state;
  if (members.some(c => state(c) === 'blocked')) return [];
  const operating = members.filter(c => {
    const away = transfers.some(t => !t.ended_at && t.alternative_id === c.id &&
      t.original_id !== c.id && centers.find(original => original.id === t.original_id)?.line_id !== line.id);
    if (c.status === 'running' && !away && (!c.order_id || c.order_id === job.id)) return true;
    const loan = transfers.find(t => !t.ended_at && t.original_id === c.id && (!t.order_id || t.order_id === job.id));
    return loan && centers.find(a => a.id === loan.alternative_id)?.status === 'running';
  });
  if (members.some(c => ['blocking', 'buffer'].includes(c.dependency_mode) && c.impact_scope !== 'none' &&
    !operating.includes(c) && state(c) !== 'bufferActive')) return [];
  return operating;
}
/** Configurable, dimensionless priority proxy; estimates are not measured lost output. */
export function rankDowntime(
  events,
  from,
  to,
  settings = {},
  now = Date.now(),
  transfers = [],
) {
  const groups = new Map();
  for (const event of events) {
    const start = Math.max(Date.parse(event.started_at), Date.parse(from));
    const end = Math.min(
      event.ended_at ? Date.parse(event.ended_at) : now,
      Date.parse(to),
      now,
    );
    const minutes = Math.max(0, (end - start) / 60000);
    if (!minutes) continue;
    const blocking = event.blocking_at_start === true;
    let blockedMinutes = blocking
      ? Math.max(
          0,
          (end -
            Math.max(
              start,
              Date.parse(event.started_at) +
                Number(event.buffer_minutes_at_start || 0) * 60000,
            )) /
            60000,
        )
      : 0;
    // Transfer history records the interval during which the original stop was mitigated.
    for (const transfer of transfers.filter(
      (x) => x.downtime_id === event.id,
    )) {
      const mitigationStart = Math.max(
        start,
        Date.parse(transfer.created_at),
        Date.parse(event.started_at) +
          Number(event.buffer_minutes_at_start || 0) * 60000,
      );
      const mitigationEnd = Math.min(
        end,
        transfer.ended_at ? Date.parse(transfer.ended_at) : now,
      );
      blockedMinutes = Math.max(
        0,
        blockedMinutes - Math.max(0, mitigationEnd - mitigationStart) / 60000,
      );
    }
    const lostUnits =
      event.rate_at_start > 0
        ? (blockedMinutes * Number(event.rate_at_start)) / 60
        : null;
    const weight = Number(settings.impact_blocking_weight ?? 2);
    const frequency = Number(settings.impact_frequency_minutes ?? 5);
    // Equivalent production minutes make unlike product units comparable.
    const score =
      minutes +
      blockedMinutes * (weight - 1) +
      frequency +
      (lostUnits === null ? 0 : blockedMinutes);
    const group = groups.get(event.reason_id) || {
      reason_id: event.reason_id,
      minutes: 0,
      score: 0,
      events: [],
      lostUnits: 0,
      hasEstimate: false,
    };
    group.minutes += minutes;
    group.score += score;
    group.events.push({ ...event, minutes, score, lostUnits });
    if (lostUnits !== null) {
      group.hasEstimate = true;
      group.lostUnits += lostUnits;
    }
    groups.set(event.reason_id, group);
  }
  return [...groups.values()].sort((a, b) => b.score - a.score);
}
