/**
 * Whale configuration helpers. No session or network objects here: model
 * catalogs, merged settings, and per-scope advisor state are testable alone.
 */

export const DEFAULT_WORKSPACE = 'D:\\DSH\\2026\\Whale';

/** A route is only offered after DSH's own model catalog resolved it. */
export function normalizeRoute(route, catalog) {
  if (route === null) return null;
  if (!route || typeof route !== 'object' || Array.isArray(route)) return null;
  const { provider, model, reasoningEffort } = route;
  if (typeof provider !== 'string' || typeof model !== 'string') return null;
  const group = catalog.groups.find((candidate) => candidate.id === provider);
  const found = group?.models.find((candidate) => candidate.id === model);
  if (!found) return null;
  const effort = typeof reasoningEffort === 'string' && reasoningEffort ? reasoningEffort : undefined;
  if (effort && !found.reasoning?.efforts.some((candidate) => candidate.id === effort)) return null;
  return {
    provider,
    model,
    ...(effort ? { reasoningEffort: effort } : {}),
  };
}

export function routeKey(route) {
  return route ? `${route.provider}::${route.model}` : 'default';
}

export function routeLabel(route, catalog) {
  if (!route) return '跟随 DSH 默认';
  const group = catalog.groups.find((candidate) => candidate.id === route.provider);
  const model = group?.models.find((candidate) => candidate.id === route.model);
  return model ? `${group.name || route.provider} · ${model.name || route.model}` : `${route.provider} · ${route.model}（当前不可用）`;
}

export function publicCatalog(catalog) {
  return {
    defaultModel: { provider: catalog.default.provider, model: catalog.default.model },
    groups: catalog.groups.map((group) => ({
      id: group.id,
      name: group.name,
      models: group.models.map((model) => ({
        id: model.id,
        name: model.name,
        ...(model.description ? { description: model.description } : {}),
        ...(model.reasoning ? { reasoning: model.reasoning } : {}),
      })),
    })),
  };
}

export const ADVISOR_MODES = ['off', 'on-demand', 'periodic'];

export function defaultAdvisor() {
  return { mode: 'off', model: null, everySteps: 5, finalReview: false };
}

/**
 * Reserved/private session scopes have ids separate from ordinary sessions,
 * or are subagent-origin. Whale task sessions are ordinary sessions with a
 * marked origin only in Whale's ledger, not in DSH's Session header.
 * Only user conversations are reviewed; advisor helper calls never recurse.
 */
export function normalizeAdvisor(input, previous, catalog) {
  const mode = ADVISOR_MODES.includes(input.mode) ? input.mode : previous.mode;
  const everySteps = Number.isInteger(input.everySteps)
    ? Math.max(1, Math.min(1000, input.everySteps)) : previous.everySteps;
  // Delivery review is off unless a session explicitly turns it on; configs
  // written before this flag existed must keep behaving like off.
  // The switch is stored independently of the mode and only bites in periodic
  // mode, so returning to periodic restores what the user last chose.
  const finalReview = typeof input.finalReview === 'boolean'
    ? input.finalReview : previous.finalReview === true;
  let model = previous.model;
  if (input.model === null) model = null;
  else if (input.model !== undefined) model = normalizeRoute(input.model, catalog);
  // The model may have become unavailable since it was saved. Keep the mode
  // and expose that explicit disabled state instead of silently using another model.
  return { mode, model, everySteps, finalReview };
}

export function advisorModeLabel(mode) {
  return mode === 'on-demand' ? '主模型按需调用' : mode === 'periodic' ? '定期审阅' : '关闭';
}
