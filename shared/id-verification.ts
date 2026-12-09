// Driver's-license identity verification for the Gemini Live camera agent.
//
// The voice model only REPORTS what it reads and sees on the card; every decision is made
// server-side by public.verify_drivers_license() against public.va_dl_registry (a stand-in
// for an issuing-authority registry, owned per user). The model gets back an outcome and a
// caller-safe message, never the registry's values or which field disagreed, so the spoken
// reply cannot be used to fish for the correct data.

export const ID_VERIFICATION_TOOL_NAME = 'verify_drivers_license';

/**
 * Presentation and tamper signs the model can report. Strong signs fail a check outright; weak
 * ones ask for a better look. None of them can turn a failed registry check into a pass.
 */
export const ID_VISUAL_FLAGS = {
  displayed_on_screen: { strength: 'strong', description: 'The card is shown on a phone/tablet/monitor screen (pixels, moiré, screen glare, bezel).' },
  paper_printout_or_photocopy: { strength: 'strong', description: 'A printout or photocopy rather than a plastic card (flat paper, no edges/thickness, toner texture).' },
  photo_area_tampered: { strength: 'strong', description: 'The portrait looks pasted over, cut, raised, or misaligned with the card background.' },
  text_misaligned_or_inconsistent_fonts: { strength: 'strong', description: 'Printed fields use mismatched fonts, sizes or alignment, or look overprinted/edited.' },
  details_inconsistent_with_each_other: { strength: 'strong', description: 'Fields on the card contradict each other (e.g. issue date after expiry, age impossible for the photo).' },
  no_hologram_or_ghost_image_on_tilt: { strength: 'weak', description: 'No hologram, ghost image or color shift was visible when the card was tilted.' },
  card_edges_damaged_or_peeling: { strength: 'weak', description: 'Lamination peeling, delaminated edges or heavy damage.' },
  card_partially_hidden: { strength: 'weak', description: 'Part of the card is covered, out of frame, or unreadable from glare or blur.' }
} as const;

export type IdVisualFlag = keyof typeof ID_VISUAL_FLAGS;
export type IdVerificationOutcome = 'verified' | 'failed' | 'retry';

export const ID_VERIFICATION_TOOL_DESCRIPTION = [
  "Verify the caller's physical driver's license against the issuing registry and check it for signs of a fake.",
  'Call it once you have read every field from the FRONT of the card on camera and the caller has tilted the card for you.',
  'Report exactly what is printed; do not guess or fill in missing characters. If a field is unreadable, set read_confidence to low.',
  'The result says verified, failed, or retry; speak only its caller_message. Never read the license number or birth date aloud.'
].join(' ');

export const ID_VERIFICATION_TOOL_PARAMETERS = {
  type: 'object',
  properties: {
    license_number: { type: 'string', description: 'The license/DL number exactly as printed (letters and digits, keep any letters).' },
    issuing_state: { type: 'string', description: 'Two-letter code of the issuing US state or territory, e.g. CA, TX, NY.' },
    first_name: { type: 'string', description: 'First (given) name as printed; include a middle name only if printed in the same field.' },
    last_name: { type: 'string', description: 'Last (family) name as printed.' },
    date_of_birth: { type: 'string', description: 'Date of birth as YYYY-MM-DD (US cards print MM/DD/YYYY).' },
    expiration_date: { type: 'string', description: 'Expiration date as YYYY-MM-DD.' },
    issue_date: { type: 'string', description: 'Issue date as YYYY-MM-DD, if printed.' },
    document_discriminator: { type: 'string', description: 'The DD / document discriminator code, if printed.' },
    read_confidence: {
      type: 'string',
      enum: ['high', 'medium', 'low'],
      description: 'How sure you are that every character above was read correctly (low if any glare, blur or guesswork).'
    },
    tilt_check_done: { type: 'boolean', description: 'True if the caller tilted the card on camera so you could look for the hologram.' },
    visual_flags: {
      type: 'array',
      items: { type: 'string', enum: Object.keys(ID_VISUAL_FLAGS) },
      description: `Signs of a fake or of a non-physical card that you actually observed; empty if none. ${Object.entries(ID_VISUAL_FLAGS).map(([flag, info]) => `${flag}: ${info.description}`).join(' ')}`
    }
  },
  // visual_flags is deliberately optional: a genuine card has none, and the app's argument
  // normalizer treats an empty array as a missing value. Absent means "none observed".
  required: ['license_number', 'issuing_state', 'first_name', 'last_name', 'date_of_birth', 'expiration_date', 'read_confidence', 'tilt_check_done']
} as const;

// The agent's instructions live in its va_agent_configs row (seeded by migration
// 20261209180000_add_drivers_license_verification.sql) so they can be edited in Settings.

const SENSITIVE_ID_FIELDS = ['license_number', 'first_name', 'last_name', 'date_of_birth', 'expiration_date', 'issue_date', 'document_discriminator'] as const;

/** Masks a license number to its last 4 characters. */
export function maskLicenseNumber(value: unknown): string {
  const clean = `${value ?? ''}`.replace(/[^A-Za-z0-9]/g, '');
  if (!clean) return '';
  return `${'•'.repeat(Math.max(0, clean.length - 4))}${clean.slice(-4)}`;
}

/**
 * The tool's arguments with personal data removed, for logs, va_tool_executions and the
 * on-screen tool feed. The license keeps its last 4 characters; everything else is redacted.
 */
export function redactIdVerificationParams(params: unknown): Record<string, unknown> {
  if (!params || typeof params !== 'object') return {};
  const safe: Record<string, unknown> = { ...(params as Record<string, unknown>) };
  for (const key of SENSITIVE_ID_FIELDS) {
    if (!(key in safe)) continue;
    safe[key] = key === 'license_number' ? maskLicenseNumber(safe[key]) : '[redacted]';
  }
  return safe;
}
