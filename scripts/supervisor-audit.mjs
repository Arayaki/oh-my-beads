#!/usr/bin/env node

/**
 * oh-my-beads deterministic Supervisor rule-engine (OPT-05).
 *
 * Pure Node.js, host-pure (no direct fs/process/child_process access), <50ms, $0.
 * Inspects the exact facts emitted by supervisor-launch.mjs, review-state.mjs,
 * subagent-stop.mjs, post-tool-verifier.mjs, and pre-tool-enforcer.mjs.
 *
 * Exports:
 *   auditFacts(facts) -> { clean, findings, p1Count, p2Count, p3Count }
 *   renderDeterministicReport({ n, trigger, feature, audit, facts }) -> W5 markdown report
 */

const AP_RE = /^AP-[1-8]$/;

const AP_META = Object.freeze({
  "AP-1": Object.freeze({ severity: "P2", name: "authority gradient" }),
  "AP-2": Object.freeze({ severity: "P1", name: "moving-scope collision" }),
  "AP-3": Object.freeze({ severity: "P1", name: "parachute patches" }),
  "AP-4": Object.freeze({ severity: "P1", name: "self-acceptance or status as acceptance" }),
  "AP-5": Object.freeze({ severity: "P2", name: "test-shaped proof" }),
  "AP-6": Object.freeze({ severity: "P2", name: "polling and loop debt" }),
  "AP-7": Object.freeze({ severity: "P2", name: "over-engineering (scope inflation)" }),
  "AP-8": Object.freeze({ severity: "P2", name: "ceremony capture" }),
});

const RISK_FACT_META = Object.freeze({
  "risk-missing": Object.freeze({
    severity: "P1",
    ap: "AP-8",
    trigger: "REVIEW-PLAN missing Risk classification",
    consequence: "Minimum review seats cannot be verified without a valid Risk tier",
  }),
  "risk-invalid": Object.freeze({
    severity: "P1",
    ap: "AP-8",
    trigger: "REVIEW-PLAN used an invalid Risk value",
    consequence: "Minimum review seats cannot be verified for an unknown Risk tier",
  }),
  "risk-below-bead-risk": Object.freeze({
    severity: "P2",
    ap: "AP-8",
    trigger: "Planned Risk was lower than Bead-Risk",
    consequence: "Review coverage was reduced below the Architect's assigned risk tier",
  }),
  "missing-downgrade-reason": Object.freeze({
    severity: "P1",
    ap: "AP-8",
    trigger: "Risk was downgraded below Bead-Risk without a Downgrade-Reason",
    consequence: "Unjustified reduction in review seat coverage",
  }),
  "r0-reason-shorter-than-20": Object.freeze({
    severity: "P2",
    ap: "AP-8",
    trigger: "R0 skip Reason was shorter than 20 characters",
    consequence: "Insufficient justification recorded for skipping review seats",
  }),
  "r0-skip-over-max-files": Object.freeze({
    severity: "P1",
    ap: "AP-8",
    trigger: "R0 skip exceeded review.skipMaxFiles reserved file limit",
    consequence: "Multi-file change bypassed review seats under an R0 skip",
  }),
  "seats-beyond-minimum-no-reason": Object.freeze({
    severity: "P3",
    ap: "none",
    trigger: "Extra seats planned beyond minimum without a Reason",
    consequence: "Additional review cost incurred without recorded rationale",
  }),
});

const REVIEW_FACT_META = Object.freeze({
  "forged-verdict": Object.freeze({
    severity: "P1",
    ap: "AP-4",
    trigger: "Forged or unauthorized seat verdict was rejected",
    consequence: "An entity other than the planned reviewer seat attempted to record a verdict",
  }),
  "late-phase-seat": Object.freeze({
    severity: "P3",
    ap: "none",
    trigger: "Late Phase 6.5 seat verdict arrived after ACCEPT",
    consequence: "Advisory: unplanned seat referenced an already accepted bead",
  }),
  "candidate-mismatch": Object.freeze({
    severity: "P1",
    ap: "AP-2",
    trigger: "Reviewer handback Candidate hash did not match the frozen candidate",
    consequence: "Review verdict may apply to a different code state than the frozen candidate",
  }),
  "counts-mismatch": Object.freeze({
    severity: "P1",
    ap: "AP-4",
    trigger: "Reviewer handback Counts did not match recorded seat verdict Counts",
    consequence: "Discrepancy between handback summary and recorded verdict severity counts",
  }),
  "out-of-scope-write": Object.freeze({
    severity: "P1",
    ap: "AP-2",
    trigger: "Worker wrote to a file outside its reserved paths",
    consequence: "Uncoordinated write outside bead reservation risks moving-scope collision",
  }),
  "round-mismatch": Object.freeze({
    severity: "P2",
    ap: "none",
    trigger: "Seat spawn prompt Round did not match the bead's current review plan round",
    consequence: "Reviewer seat may have been briefed with a stale round number",
  }),
  "malformed-counts": Object.freeze({
    severity: "P1",
    ap: "AP-4",
    trigger: "Seat verdict had missing or malformed Counts (P1/P2/P3)",
    consequence: "Verdict failed closed because P1 count could not be verified",
  }),
  "candidate-pause-write": Object.freeze({
    severity: "P1",
    ap: "AP-2",
    trigger: "Write occurred during candidate pause between [DONE] and [REVIEW-PLAN]",
    consequence: "Code mutated after Worker declared completion and before candidate freeze",
  }),
  "verdict-overwrite-blocked": Object.freeze({
    severity: "P1",
    ap: "AP-4",
    trigger: "Duplicate or overwriting seat verdict was blocked",
    consequence: "A seat attempted to overwrite an already-recorded verdict for the same round",
  }),
  "partial-grant": Object.freeze({
    severity: "P2",
    ap: "none",
    trigger: "File reservation grant was partial (some paths denied)",
    consequence: "Worker proceeded without full exclusive coverage over requested paths",
  }),
  "unverified-grant": Object.freeze({
    severity: "P2",
    ap: "none",
    trigger: "File reservation response could not be verified as structured grant",
    consequence: "Lock coverage could not be confirmed deterministically",
  }),
  "glob-reservation": Object.freeze({
    severity: "P2",
    ap: "none",
    trigger: "Broad glob pattern used in file reservation",
    consequence: "Non-directory-rooted glob reservation weakens candidate scope isolation",
  }),
});

const SEVERITY_ORDER = Object.freeze({ P1: 1, P2: 2, P3: 3 });

function normFactName(entry) {
  if (typeof entry === "string") return entry;
  if (entry && typeof entry === "object" && typeof entry.fact === "string") return entry.fact;
  return "";
}

/**
 * Deterministically audit a Supervisor facts object for SLP anomalies.
 * Pure function: no I/O, no ambient clock, no module state.
 *
 * @param {object} facts — output of buildFacts()
 * @returns {{ clean: boolean, findings: Array<object>, p1Count: number, p2Count: number, p3Count: number }}
 */
export function auditFacts(facts) {
  const findings = [];
  const seen = new Set();

  const add = ({ severity, ap, rule, bead = null, trigger, consequence, evidence, counterevidence }) => {
    const key = `${bead || "*"}::${rule}`;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push({
      severity,
      ap: ap || "none",
      rule,
      bead,
      trigger,
      consequence,
      evidence,
      counterevidence: counterevidence || "Unknown (deterministic rule-engine did not inspect transcripts or git diff)",
    });
  };

  const beads = Array.isArray(facts?.beads) ? facts.beads : [];
  for (const b of beads) {
    if (!b || typeof b !== "object") continue;
    const id = String(b.bead || "unknown");

    // 1. Any AP-1..AP-8 tag in b.ap
    for (const rawTag of Array.isArray(b.ap) ? b.ap : []) {
      const tag = String(rawTag || "").trim();
      if (!AP_RE.test(tag)) continue;
      const meta = AP_META[tag];
      add({
        severity: meta.severity,
        ap: tag,
        rule: `ap:${tag}`,
        bead: id,
        trigger: `Anti-pattern ${tag} (${meta.name}) recorded on ${id}`,
        consequence: `Hook checkpoint flagged ${tag} (${meta.name}) during bead execution`,
        evidence: `reviews/${id}.json: ap includes ${tag}`,
      });
    }

    // 2. Any riskFacts() anomaly
    for (const rf of Array.isArray(b.risk_facts) ? b.risk_facts : []) {
      const name = String(rf || "").trim();
      if (!name) continue;
      if (name.startsWith("seats-below-minimum:")) {
        const missing = name.slice("seats-below-minimum:".length);
        add({
          severity: "P1",
          ap: "AP-4",
          rule: `risk_fact:${name}`,
          bead: id,
          trigger: `Planned seats for ${id} (${b.risk || "?"}) omitted required seat(s): ${missing}`,
          consequence: "Required review coverage for this risk tier was skipped",
          evidence: `reviews/${id}.json: risk_facts includes ${name}`,
        });
        continue;
      }
      const meta = RISK_FACT_META[name];
      if (meta) {
        add({
          severity: meta.severity,
          ap: meta.ap,
          rule: `risk_fact:${name}`,
          bead: id,
          trigger: `${meta.trigger} on ${id}`,
          consequence: meta.consequence,
          evidence: `reviews/${id}.json: risk_facts includes ${name}`,
        });
      } else {
        add({
          severity: "P2",
          ap: "none",
          rule: `risk_fact:${name}`,
          bead: id,
          trigger: `Risk anomaly "${name}" recorded on ${id}`,
          consequence: "Review plan deviated from risk policy",
          evidence: `reviews/${id}.json: risk_facts includes ${name}`,
        });
      }
    }

    // 3. Any review/hook fact anomaly in b.facts
    for (const rawFact of Array.isArray(b.facts) ? b.facts : []) {
      const name = normFactName(rawFact).trim();
      if (!name) continue;
      const meta = REVIEW_FACT_META[name];
      if (!meta) continue;
      add({
        severity: meta.severity,
        ap: meta.ap,
        rule: `fact:${name}`,
        bead: id,
        trigger: `${meta.trigger} on ${id}`,
        consequence: meta.consequence,
        evidence: `reviews/${id}.json: facts includes ${name}`,
      });
    }

    // 4. Boolean b.review_voided === true
    if (b.review_voided === true) {
      const voidDetail = b.void?.path ? ` (path=${b.void.path}, by=${b.void.by || "unknown"})` : "";
      add({
        severity: "P1",
        ap: "AP-2",
        rule: "review_voided",
        bead: id,
        trigger: `Review candidate for ${id} was voided by a write after freeze${voidDetail}`,
        consequence: "Code changed after review freeze without a fresh review round",
        evidence: `reviews/${id}.json: review_voided=true${voidDetail}`,
      });
    }

    // 5. b.ignored.length > 0
    if (Array.isArray(b.ignored) && b.ignored.length > 0) {
      const first = b.ignored[0];
      const summary = first?.reason ? `${first.event || "event"}: ${first.reason}` : `${b.ignored.length} event(s)`;
      add({
        severity: "P2",
        ap: "none",
        rule: "ignored_events",
        bead: id,
        trigger: `${b.ignored.length} ignored review transition(s) on ${id} (first: ${summary})`,
        consequence: "Rejected protocol messages indicate sequencing errors or invalid state transitions",
        evidence: `reviews/${id}.json: ignored.length=${b.ignored.length}`,
      });
    }

    // 6. Closed without recorded ACCEPT
    const isClosed = b.status === "closed" || b.status === "done" || b.closed === true;
    if (isClosed && b.decision !== "ACCEPT") {
      add({
        severity: "P1",
        ap: "AP-4",
        rule: "closed-without-accept",
        bead: id,
        trigger: `Bead ${id} is closed (status=${b.status || "closed"}) without a recorded ACCEPT decision`,
        consequence: "Work was closed without completing Master acceptance",
        evidence: `reviews/${id}.json: status=${b.status}, decision=${b.decision ?? "null"}`,
      });
    }

    // 7. Missing or non-APPROVE planned seat on accepted/closed bead
    if (isClosed || b.status === "accepted" || b.decision === "ACCEPT") {
      const seats = Array.isArray(b.seats) ? b.seats : [];
      const returned = b.seats_returned && typeof b.seats_returned === "object" ? b.seats_returned : {};
      for (const seat of seats) {
        const ret = returned[seat];
        const roundBad = Number.isInteger(b.round) && Number.isInteger(ret?.round) && ret.round !== b.round;
        if (!ret || ret.verdict !== "APPROVE" || ret.p1 !== 0 || roundBad) {
          add({
            severity: "P1",
            ap: "AP-4",
            rule: `missing-planned-seat:${seat}`,
            bead: id,
            trigger: `Planned seat "${seat}" missing or not clean APPROVE (P1=0) on ${id}`,
            consequence: "Bead reached accepted/closed state without a clean verdict from every planned seat",
            evidence: `reviews/${id}.json: seats=${JSON.stringify(seats)}, seats_returned.${seat}=${JSON.stringify(ret ?? null)}`,
          });
        }
      }
    }
  }

  // 8. Session-wide hook_health checks
  const hh = facts?.hook_health && typeof facts.hook_health === "object" ? facts.hook_health : {};
  for (const rawHf of Array.isArray(hh.facts) ? hh.facts : []) {
    const name = normFactName(rawHf).trim();
    if (!name) continue;
    if (name === "gate-blind") {
      add({
        severity: "P1",
        ap: "AP-4",
        rule: "hook_health:gate-blind",
        trigger: "Done gate was blind (gate-blind: msg_seen=0 when done() ran)",
        consequence: "Main thread closed or attempted to close a bead while PostToolUse had seen zero msg() calls",
        evidence: `hook-health.json: facts includes gate-blind (msg_seen=${hh.msg_seen ?? 0})`,
      });
    } else {
      add({
        severity: "P2",
        ap: "none",
        rule: `hook_health:fact:${name}`,
        trigger: `Hook health recorded anomaly fact "${name}"`,
        consequence: "Session hook telemetry reported an abnormal condition",
        evidence: `hook-health.json: facts includes ${name}`,
      });
    }
  }

  for (const rawAp of Array.isArray(hh.ap) ? hh.ap : []) {
    const tag = String(rawAp || "").trim();
    if (!AP_RE.test(tag)) continue;
    const meta = AP_META[tag];
    add({
      severity: meta.severity,
      ap: tag,
      rule: `hook_health:ap:${tag}`,
      trigger: `Session hook health recorded ${tag} (${meta.name})`,
      consequence: `Hook checkpoint flagged ${tag} (${meta.name}) at session level`,
      evidence: `hook-health.json: ap includes ${tag}`,
    });
  }

  if (Array.isArray(hh.errors) && hh.errors.length > 0) {
    add({
      severity: "P2",
      ap: "none",
      rule: "hook_health:errors",
      trigger: `hook-health.json recorded ${hh.errors.length} error(s)`,
      consequence: "Hook errors may have prevented review or enforcement checks from recording state",
      evidence: `hook-health.json: errors.length=${hh.errors.length}`,
    });
  } else if (hh.error) {
    add({
      severity: "P2",
      ap: "none",
      rule: "hook_health:error",
      trigger: `hook-health.json recorded error: ${String(hh.error)}`,
      consequence: "Hook error may have prevented review or enforcement checks from recording state",
      evidence: `hook-health.json: error=${JSON.stringify(hh.error)}`,
    });
  }

  // 8b. Round-keyed Batch Verifier audit (V3-04 Hybrid Option C)
    const roundMatch = /^round-(\d+)$/.exec(String(facts?.trigger || ""));
  if (roundMatch) {
    const k = roundMatch[1];
    const kNum = parseInt(k, 10);
    const roundBeads = beads.filter((b) => {
      if (!b || typeof b !== "object") return false;
      if (b.phase === undefined || b.phase === null) return true;
      return Number(b.phase) === kNum;
    });
    const hasNonR0 = roundBeads.some((b) => b.risk && b.risk !== "R0");
    if (hasNonR0) {
      const bv = hh.batch_verifiers && typeof hh.batch_verifiers === "object" ? hh.batch_verifiers[k] : null;
      if (!bv || typeof bv !== "object") {
        add({
          severity: "P1",
          ap: "AP-8",
          rule: "missing-batch-verifier",
          trigger: `Round ${k} closed with non-R0 bead(s) but no verifier (MODE: batch) completion recorded for round ${k}`,
          consequence: "Phase-level integration and regression verification did not run or was not recorded for this round",
          evidence: `hook-health.json: batch_verifiers[${JSON.stringify(k)}] is missing (trigger=${facts.trigger})`,
        });
      } else if (bv.result !== "APPROVE" || bv.commands_ok !== true) {
        add({
          severity: "P1",
          ap: "AP-4",
          rule: "batch-verifier-failed",
          trigger: `Round ${k} batch verifier did not pass cleanly (result=${bv.result ?? "null"}, commands_ok=${bv.commands_ok === true})`,
          consequence: "Phase closed without a command-verified APPROVE from verifier (MODE: batch)",
          evidence: `hook-health.json: batch_verifiers[${JSON.stringify(k)}]=${JSON.stringify(bv)}`,
        });
      }
    }
  }

  // 9. Peer stop with missing handback
  const hbAnomalies = Array.isArray(facts?.handback_anomalies) ? facts.handback_anomalies : [];
  for (let i = 0; i < hbAnomalies.length; i++) {
    const entry = hbAnomalies[i];
    if (!entry || typeof entry !== "object") continue;
    const who = entry.agent_id || entry.key || entry.role || `peer-${i + 1}`;
    add({
      severity: "P2",
      ap: "none",
      rule: `handback:${who}`,
      bead: entry.bead || null,
      trigger: `Peer stop handback anomaly for ${who} (${entry.state || "missing-handback"})`,
      consequence: "Peer stopped without a valid HANDBACK block or failed handback verification",
      evidence: `subagent-tracking.json: ${who} (${JSON.stringify(entry.problems || entry.state || "missing")})`,
    });
  }

  const subagents = Array.isArray(facts?.subagents) ? facts.subagents : [];
  for (let i = 0; i < subagents.length; i++) {
    const sa = subagents[i];
    if (!sa || typeof sa !== "object") continue;
    const missing = sa.handback_missing === true || sa.status === "blocked" || (Array.isArray(sa.problems) && sa.problems.length > 0);
    if (!missing) continue;
    const who = sa.id || sa.role || `subagent-${i + 1}`;
    add({
      severity: "P2",
      ap: "none",
      rule: `subagent-handback:${who}`,
      bead: sa.bead || null,
      trigger: `Peer ${who} stopped with missing or blocked handback`,
      consequence: "Subagent deliverable/handback verification did not pass cleanly",
      evidence: `subagent-tracking.json: ${who} status=${sa.status || "unknown"}`,
    });
  }

  findings.sort((a, b) => (SEVERITY_ORDER[a.severity] || 9) - (SEVERITY_ORDER[b.severity] || 9));

  let p1Count = 0;
  let p2Count = 0;
  let p3Count = 0;
  for (const f of findings) {
    if (f.severity === "P1") p1Count++;
    else if (f.severity === "P2") p2Count++;
    else p3Count++;
  }

  return {
    clean: findings.length === 0,
    escalate: p1Count > 0 || p2Count > 0,
    findings,
    p1Count,
    p2Count,
    p3Count,
  };
}

function escapeCell(v) {
  return String(v ?? "-").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

/**
 * Render a W5-compliant Supervisor report from deterministic audit results.
 * Matches classifyReport() and gateCheck() contracts in supervisor-launch.mjs.
 *
 * @param {{ n: number, trigger: string, feature: string, audit: object, facts: object }} opts
 * @returns {string}
 */
export function renderDeterministicReport({ n, trigger, feature, audit, facts }) {
  const beads = Array.isArray(facts?.beads) ? facts.beads : [];
  const hh = facts?.hook_health && typeof facts.hook_health === "object" ? facts.hook_health : {};
  const hhFacts = Array.isArray(hh.facts) && hh.facts.length ? hh.facts.join(", ") : "none";
  const hhAp = Array.isArray(hh.ap) && hh.ap.length ? hh.ap.join(", ") : "none";

  const lines = [
    `Supervisor-Report: ${n}`,
    `Trigger: ${trigger}`,
    `Feature: ${feature}`,
    "Engine: deterministic",
    "Status: COMPLETE",
    `P1-Count: ${audit.p1Count}`,
    `P2-Count: ${audit.p2Count}`,
    `P3-Count: ${audit.p3Count}`,
    "## Facts",
    `Hook-Health: msg_seen=${hh.msg_seen ?? 0}, facts=${hhFacts}, ap=${hhAp}`,
  ];

  if (beads.length === 0) {
    lines.push("Beads: none recorded");
  } else {
    lines.push("| Bead | Status | Round | Risk | Seats | Voided | AP | Facts |");
    lines.push("|------|--------|-------|------|-------|--------|----|-------|");
    for (const b of beads) {
      const seats = Array.isArray(b.seats) && b.seats.length ? b.seats.join(",") : "none";
      const ap = Array.isArray(b.ap) && b.ap.length ? b.ap.join(",") : "none";
      const allFacts = [
        ...(Array.isArray(b.risk_facts) ? b.risk_facts : []),
        ...(Array.isArray(b.facts) ? b.facts.map(normFactName) : []),
      ].filter(Boolean);
      lines.push(
        `| ${escapeCell(b.bead)} | ${escapeCell(b.status)} | ${escapeCell(b.round)} | ${escapeCell(b.risk || "-")} | ${escapeCell(seats)} | ${b.review_voided ? "true" : "false"} | ${escapeCell(ap)} | ${escapeCell(allFacts.length ? allFacts.join(",") : "none")} |`
      );
    }
  }

  lines.push("## Findings");
  if (audit.findings.length === 0) {
    lines.push("None.");
  } else {
    audit.findings.forEach((f, idx) => {
      lines.push(`### S${n}-F${idx + 1} ${f.severity} ${f.ap}`);
      lines.push(`Trigger: ${f.trigger}`);
      lines.push(`Consequence: ${f.consequence}`);
      lines.push(`Evidence: ${f.evidence}`);
      lines.push(`Counterevidence-Or-Unknown: ${f.counterevidence}`);
    });
  }

  lines.push("## Open-Questions");
  if (audit.findings.length === 0) {
    lines.push("None.");
  } else {
    audit.findings.forEach((f, idx) => {
      if (f.severity === "P1" || f.severity === "P2") {
        lines.push(`- S${n}-F${idx + 1}: What caused "${f.trigger}" and what action (ACT/REJECT/ESCALATE) is recorded?`);
      }
    });
  }

  lines.push("## Unchecked");
  lines.push("- Transcripts, git diff, and bead descriptions were not inspected (deterministic rule-engine run).");
  lines.push("END-OF-REPORT");
  lines.push("");

  return lines.join("\n");
}
