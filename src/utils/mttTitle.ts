// Shared with registration, which must not load the illustration catalogue on startup.
import { cutNumberFormat } from './format';
const fmt = cutNumberFormat('en-US', { maximumFractionDigits: 2 });

export function mttTitle(tournament: unknown, fallback?: string): string {
  const t = (tournament ?? {}) as Record<string, unknown>;
  const artwork = (t.mtt_artwork ?? t.mttArtwork) as { includeGuarantee?: boolean } | undefined;
  const dynamic = artwork?.includeGuarantee === true;
  if (!dynamic && fallback !== undefined) return fallback;
  const title =
    String(t.name ?? fallback ?? '')
      .trim()
      .replace(/\s+\((NLH|PLO[4568]?)\)$/i, '') || 'Tournament';
  if (!dynamic) return title;
  // Only strip marked amounts. Flight numbers are part of the event name.
  const base = title.replace(
    /(?:\s+-)?\s+[\d,.]+(?:[km](?:\s*(?:gtd|guaranteed?))?|\s*(?:gtd|guaranteed?))$/i,
    ''
  );
  const amount = Number(t.guaranteed_prize ?? t.guaranteedPrize);
  if (!Number.isFinite(amount) || amount <= 0) return base;
  return base + ' ' + (amount % 1000 === 0 ? fmt.format(amount / 1000) + 'K' : fmt.format(amount));
}

// Optional captions for recurring names. Keep the registered name on the
// card, invites and receipts. Never translate unknown club names or amounts.
const captions: Record<string, readonly [string, string]> = {
  'morning free buy': ['Free Buy De La Mañana', 'Free Buy Da Manhã'],
  'midnight free buy': ['Free Buy De Medianoche', 'Free Buy Da Meia-Noite'],
  'midday free buy': ['Free Buy Del Mediodía', 'Free Buy Do Meio-Dia'],
  'prime time free buy': ['Free Buy En Horario Estelar', 'Free Buy Em Horário Nobre'],
  'afternoon free buy': ['Free Buy De La Tarde', 'Free Buy Da Tarde'],
  'afternoon deep stack': ['Deep Stack De La Tarde', 'Deep Stack Da Tarde'],
  'happy hour bounty': ['Recompensa Happy Hour', 'Recompensa Happy Hour'],
  'sunrise bounty': ['Recompensa Del Amanecer', 'Recompensa Do Amanhecer'],
  'lunch rush': ['Hora Del Almuerzo', 'Hora Do Almoço'],
  'dinner break plo': ['Pausa Para Cenar PLO', 'Pausa Para Jantar PLO'],
  'wednesday plo stack': ['PLO Stack Del Miércoles', 'PLO Stack De Quarta'],
  'last chance six-card plo': [
    'Última Oportunidad PLO De Seis Cartas',
    'Última Chance PLO De Seis Cartas',
  ],
  'monday knockout': ['Knockout Del Lunes', 'Knockout De Segunda'],
  'thursday night pko': ['PKO Del Jueves Por La Noche', 'PKO De Quinta À Noite'],
  'late night pko': ['PKO De Madrugada', 'PKO Da Madrugada'],
  'six-card feature': ['Especial De Seis Cartas', 'Especial De Seis Cartas'],
  'five-card bounty': ['Recompensa De Cinco Cartas', 'Recompensa De Cinco Cartas'],
  'omaha thursday opener': ['Apertura Omaha Del Jueves', 'Abertura Omaha De Quinta'],
  'union grand championship': ['Gran Campeonato De La Unión', 'Grande Campeonato Da União'],
  'evening mystery bounty': ['Recompensa Misteriosa Nocturna', 'Recompensa Misteriosa Da Noite'],
  'afternoon mystery bounty': [
    'Recompensa Misteriosa De La Tarde',
    'Recompensa Misteriosa Da Tarde',
  ],
  'afternoon bounty': ['Recompensa De La Tarde', 'Recompensa Da Tarde'],
  'midday turbo': ['Turbo Del Mediodía', 'Turbo Do Meio-Dia'],
  'union morning classic': ['Clásico Matinal De La Unión', 'Clássico Matinal Da União'],
  'midweek mystery': ['Misterio De Mitad De Semana', 'Mistério Do Meio Da Semana'],
  'wednesday feature': ['Especial Del Miércoles', 'Especial De Quarta'],
  'midweek bounty': ['Recompensa De Mitad De Semana', 'Recompensa Do Meio Da Semana'],
  'midweek reload': ['Recarga De Mitad De Semana', 'Recarga Do Meio Da Semana'],
};
export function mttCaption(t: unknown, language: string) {
  if (language !== 'es' && language !== 'pt') return '';
  const text = mttTitle(t);
  const pt = language === 'pt';
  const index = pt ? 1 : 0;
  const feeder = /^Satellite Into /i.test(text);
  const core = text.replace(/^Satellite Into /i, '');
  const label = core
    .toLowerCase()
    .replace(/six card/, 'six-card')
    .replace(/ \(nlh deep\)$/, '');
  const nightly = /^Nightly ([0-9][\d,.]*[KM]?)$/i.exec(core);
  const sunday = /^Sunday ([0-9][\d,.]*) Deep Stack$/i.exec(core);
  const chips =
    /^(Daily )?([0-9]+) Chip (Bounty Freezeout|Freezeout|Bankroll Builder)( - [0-9.,]+[KM]? GTD)?$/i.exec(
      core
    );
  let translated = Object.prototype.hasOwnProperty.call(captions, label)
    ? captions[label][index]
    : '';
  if (nightly) translated = (pt ? 'Noturno ' : 'Nocturno ') + nightly[1];
  if (sunday) translated = 'Domingo ' + sunday[1] + ' Deep Stack';
  if (chips)
    translated =
      (chips[1] ? (pt ? 'Diário ' : 'Diario ') : '') +
      chips[2] +
      ' Fichas ' +
      chips[3] +
      (chips[4] ?? '');
  if (feeder) return (pt ? 'Satélite Para ' : 'Satélite A ') + (translated || core);
  return translated;
}
