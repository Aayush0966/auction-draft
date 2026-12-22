// Unbiased AI Judge for end-of-round lineup evaluation (+1 extra vote).
// Supports free-tier LLM APIs (Groq, Gemini, Cerebras, OpenRouter) with a fast deterministic fallback.
'use strict';

const { FOOTBALL_SQUAD_SIZE, XI_SIZE, isFootball, FORMATIONS, formationOf, playerMeta, normalizePitch } = require('./football');

const TIMEOUT_MS = 3200;

function env(name) {
  return String(process.env[name] || '').trim();
}

function hasExternalLlm() {
  if (env('AI_JUDGE_DISABLE') === '1') return false;
  return Boolean(env('GROQ_API_KEY') || env('GEMINI_API_KEY') || env('CEREBRAS_API_KEY') || env('OPENROUTER_API_KEY'));
}

function serializeAnonymousLineups(room) {
  const football = isFootball(room.theme);
  return room.ps.map((p, idx) => {
    const base = {
      lineupIndex: idx,
      moneyLeft: p.money,
      picks: p.slots.map(s => {
        if (!football) return { item: s.t, paid: s.p };
        const m = playerMeta(s.t);
        return { player: s.t, pos: m.pos, ovr: m.ovr, paid: s.p };
      }),
    };
    if (football) {
      const form = formationOf(p.formation);
      const tpl = FORMATIONS[form] || [];
      const squadSize = Math.max(FOOTBALL_SQUAD_SIZE, p.slots.length);
      const pitch = normalizePitch(p.pitch, p.slots.length, squadSize);
      const xiLen = tpl.length || XI_SIZE;
      base.formation = form;
      base.xi = pitch.slice(0, xiLen).map((slotIdx, nodeIdx) => ({
        slot: tpl[nodeIdx]?.label || `Slot${nodeIdx + 1}`,
        player: slotIdx >= 0 ? p.slots[slotIdx]?.t || null : null,
      }));
      base.bench = pitch.slice(xiLen).map((slotIdx, bIdx) => ({
        slot: `SUB${bIdx + 1}`,
        player: slotIdx >= 0 ? p.slots[slotIdx]?.t || null : null,
      }));
    }
    return base;
  });
}

function buildJudgePrompt(room) {
  const lineups = serializeAnonymousLineups(room);
  const football = isFootball(room.theme);
  const criteria = football
    ? 'Evaluate tactical balance across GK/DEF/MID/FWD, star power (OVR), chemistry of players in natural positions, and budget efficiency.'
    : 'Evaluate overall cohesion, standout star picks, theme fit, and smart auction value.';
  return {
    system:
      'You are an impartial, sharp competition judge in a multiplayer auction draft game. ' +
      'Choose the SINGLE best anonymous lineup (never reveal personal bias). ' +
      'Return strict JSON only: {"pick": <integer lineupIndex 0..N-1>, "reason": "<one crisp, punchy sentence explaining why this lineup stands out>"}.',
    user: JSON.stringify({
      theme: room.theme,
      criteria,
      lineupsCount: lineups.length,
      lineups,
    }),
  };
}

function cleanReason(raw, fallback) {
  const text = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!text) return fallback;
  return text.length > 180 ? text.slice(0, 177).trimEnd() + '...' : text;
}

function parseJudgeJson(rawText, count, modelLabel) {
  let obj;
  try {
    obj = JSON.parse(String(rawText || '').trim());
  } catch {
    const m = String(rawText || '').match(/\{[\s\S]*\}/);
    if (!m) return null;
    try {
      obj = JSON.parse(m[0]);
    } catch {
      return null;
    }
  }
  const pick = Number(obj?.pick);
  if (!Number.isInteger(pick) || pick < 0 || pick >= count) return null;
  const reason = cleanReason(obj?.reason, 'Strongest overall balance, star quality, and auction value.');
  return { pick, reason, model: modelLabel };
}

async function callOpenAiStyle(url, key, model, label, prompt, extraHeaders = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${key}`,
      ...extraHeaders,
    },
    body: JSON.stringify({
      model,
      temperature: 0.35,
      max_tokens: 180,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: prompt.system },
        { role: 'user', content: prompt.user },
      ],
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`${label} HTTP ${res.status}`);
  const data = await res.json();
  return { text: data?.choices?.[0]?.message?.content || '', label: `${label} (${model})` };
}

async function callGemini(key, model, prompt, count) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: prompt.system }] },
      contents: [{ parts: [{ text: prompt.user }] }],
      generationConfig: {
        temperature: 0.35,
        maxOutputTokens: 180,
        responseMimeType: 'application/json',
        responseSchema: {
          type: 'OBJECT',
          properties: {
            pick: { type: 'INTEGER' },
            reason: { type: 'STRING' },
          },
          required: ['pick', 'reason'],
        },
      },
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Gemini HTTP ${res.status}`);
  const data = await res.json();
  const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  return parseJudgeJson(text, count, `Gemini (${model})`);
}

function smartLocalJudge(room) {
  const ps = room.ps || [];
  if (!ps.length) return { pick: 0, reason: 'Default pick.', model: 'Tactical AI Judge' };
  const football = isFootball(room.theme);

  let bestIdx = 0;
  let bestScore = -Infinity;
  let bestHighlights = [];

  ps.forEach((p, idx) => {
    if (!p.slots.length) return;
    if (football) {
      const form = formationOf(p.formation);
      const tpl = FORMATIONS[form] || [];
      const squadSize = Math.max(FOOTBALL_SQUAD_SIZE, p.slots.length);
      const pitch = normalizePitch(p.pitch, p.slots.length, squadSize);
      const xiLen = tpl.length || XI_SIZE;
      const groups = new Set();
      let ovrSum = 0;
      let xiCount = 0;
      let benchScore = 0;
      let tier1Count = 0;
      let chemPoints = 0;
      const rated = [];

      pitch.forEach((slotIdx, nodeIdx) => {
        if (slotIdx < 0) return;
        const item = p.slots[slotIdx];
        if (!item) return;
        const meta = playerMeta(item.t);
        if (meta.tier === 1) tier1Count++;
        if (nodeIdx < xiLen) {
          ovrSum += meta.ovr;
          xiCount++;
          groups.add(meta.group);
          const node = tpl[nodeIdx];
          if (node) {
            if (meta.pos === node.label || meta.pos === node.label.replace(/^[LRC]/, '')) chemPoints += 2.5;
            else if (meta.group === node.group) chemPoints += 1.2;
          }
        } else {
          benchScore += meta.ovr * 0.25 + (meta.tier === 1 ? 1.5 : 0);
        }
        rated.push({ name: item.t, ovr: meta.ovr });
      });

      const avgOvr = xiCount ? ovrSum / xiCount : 0;
      const score = avgOvr * 2 + groups.size * 8 + tier1Count * 2.2 + chemPoints + benchScore * 0.08 + p.money * 0.08;
      if (score > bestScore) {
        bestScore = score;
        bestIdx = idx;
        bestHighlights = rated.sort((a, b) => b.ovr - a.ovr).slice(0, 3).map(x => x.name);
      }
    } else {
      const paidTotal = p.slots.reduce((s, x) => s + (x.p || 0), 0);
      const paidPicks = p.slots.filter(x => x.p > 0).length;
      const topPick = [...p.slots].sort((a, b) => (b.p || 0) - (a.p || 0));
      const score = paidTotal * 1.4 + paidPicks * 6 + p.slots.length * 4 + p.money * 0.35;
      if (score > bestScore) {
        bestScore = score;
        bestIdx = idx;
        bestHighlights = topPick.slice(0, 3).map(x => x.t);
      }
    }
  });

  const winner = ps[bestIdx];
  const names = bestHighlights.join(', ');
  const reason = football
    ? `Standout ${winner.formation || '4-3-3'} balance and top star power led by ${names || 'the core XI'}.`
    : `Strongest synergy and auction value anchored by ${names || 'key winning bids'}.`;

  return { pick: bestIdx, reason, model: 'Tactical AI Judge' };
}

async function judgeLineups(room) {
  const count = room.ps?.length || 0;
  if (!count) return { pick: 0, reason: '', model: 'Tactical AI Judge' };
  if (!hasExternalLlm()) return smartLocalJudge(room);

  const prompt = buildJudgePrompt(room);
  const preferred = env('AI_PROVIDER').toLowerCase();
  const groqKey = env('GROQ_API_KEY');
  const geminiKey = env('GEMINI_API_KEY');
  const cerebrasKey = env('CEREBRAS_API_KEY');
  const openRouterKey = env('OPENROUTER_API_KEY');

  const attempts = [];
  if (groqKey) {
    attempts.push({
      id: 'groq',
      run: async () => {
        const model = env('GROQ_MODEL') || 'llama-3.3-70b-versatile';
        const res = await callOpenAiStyle('https://api.groq.com/openai/v1/chat/completions', groqKey, model, 'Groq', prompt);
        return parseJudgeJson(res.text, count, res.label);
      },
    });
  }
  if (geminiKey) {
    attempts.push({
      id: 'gemini',
      run: () => callGemini(geminiKey, env('GEMINI_MODEL') || 'gemini-2.5-flash', prompt, count),
    });
  }
  if (cerebrasKey) {
    attempts.push({
      id: 'cerebras',
      run: async () => {
        const model = env('CEREBRAS_MODEL') || 'llama3.1-8b';
        const res = await callOpenAiStyle('https://api.cerebras.ai/v1/chat/completions', cerebrasKey, model, 'Cerebras', prompt);
        return parseJudgeJson(res.text, count, res.label);
      },
    });
  }
  if (openRouterKey) {
    attempts.push({
      id: 'openrouter',
      run: async () => {
        const model = env('OPENROUTER_MODEL') || 'meta-llama/llama-3.3-70b-instruct:free';
        const res = await callOpenAiStyle('https://openrouter.ai/api/v1/chat/completions', openRouterKey, model, 'OpenRouter', prompt, {
          'HTTP-Referer': 'https://auctiondraft.lowkeybuilds.dev',
          'X-Title': 'Auction Draft',
        });
        return parseJudgeJson(res.text, count, res.label);
      },
    });
  }

  if (preferred) {
    attempts.sort((a, b) => (a.id === preferred ? -1 : b.id === preferred ? 1 : 0));
  }

  for (const a of attempts) {
    try {
      const verdict = await a.run();
      if (verdict) return verdict;
    } catch {
      // Try next configured provider or fall back cleanly to smartLocalJudge
    }
  }

  return smartLocalJudge(room);
}

module.exports = {
  hasExternalLlm,
  judgeLineups,
  smartLocalJudge,
};
