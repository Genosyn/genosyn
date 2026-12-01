import { normalizeEmail } from "../../lib/emailAddress.js";
import { baseDomainOf, hostOf } from "./addressIndex.js";

/**
 * What an e-signature service's email says about a document.
 *
 * People sign outside Genosyn. The buyer's legal team sends a DocuSign, the
 * owner signs it on their phone, and the only record the company holds is the
 * service's notice in the mailbox: "Your document has been completed. All
 * parties have signed the envelope 'Order Form'". That notice arrives in its own
 * thread, from the service's address, and usually never names the customer, so
 * an AI Employee reading the deal's thread — or searching the mailbox for the
 * customer's name — never sees it, and goes on asking for a signature that is
 * already on the page.
 *
 * This module reads one such email into a status. It is a pure function of the
 * message, so each provider's wording is pinned by a unit test:
 *
 *  - **The sender decides the provider.** Only mail from a service's own domain
 *    is read, and a broad domain the service shares with its parent company
 *    (adobe.com, dropbox.com, zoho.com, box.com) also needs the service's name
 *    on the From line. A display name alone proves nothing. The service's own
 *    marketing names no status and reads as nothing.
 *  - **The subject speaks first.** It is the service's headline ("Completed:",
 *    "Declined:", "X has requested your signature on Y"). The body is read only
 *    when the subject says nothing, and then only in the present tense: a request
 *    that explains "once everyone has signed, you'll get a copy" is a request.
 *  - **Strongest status wins**: a void or a decline ends the envelope, then
 *    "completed" (everyone signed), then one party's signature, a reminder, and
 *    a request.
 *  - **The parties are the addresses the notice names**, minus the service's own
 *    and the company's. On a DocuSign that is the envelope's sender, which is how
 *    a notice is tied back to the customer whose thread it belongs to.
 *
 * A notice is evidence, never authority. `From:` is free text (see
 * `senderVerification.ts`), so a forged "Completed" reads exactly like a real
 * one here. Callers show what the notice says and let a person or the asking
 * employee act on it; nothing in Genosyn answers a Decision, sends mail or
 * changes a record because a notice said so.
 */

export type EsignProviderId =
  | "docusign"
  | "adobe_sign"
  | "dropbox_sign"
  | "pandadoc"
  | "signnow"
  | "zoho_sign"
  | "box_sign"
  | "yousign"
  | "signeasy"
  | "onespan_sign"
  | "signwell";

/**
 * - `requested`: someone sent a document out for signature.
 * - `reminder`: the service is chasing a signature that is still owed.
 * - `signed`: one party signed; others may still owe theirs.
 * - `completed`: every party signed. The document is executed.
 * - `declined`: a signer refused. The envelope is over.
 * - `voided`: the sender withdrew or cancelled it. The envelope is over.
 */
export type EsignStatus = "requested" | "reminder" | "signed" | "completed" | "declined" | "voided";

export const ESIGN_STATUSES: readonly EsignStatus[] = [
  "requested",
  "reminder",
  "signed",
  "completed",
  "declined",
  "voided",
];

export type EsignNotice = {
  provider: EsignProviderId;
  providerLabel: string;
  status: EsignStatus;
  /** The document or envelope name, best effort; "" when the notice names none. */
  document: string;
  /** Lowercased addresses the notice names, other than the service's and the company's. */
  parties: string[];
  /** The person the service mailed on behalf of ("Danielle Gwin via Docusign"), when the From line says. */
  onBehalfOf: string | null;
};

type ProviderRule = {
  id: EsignProviderId;
  label: string;
  /** Registered domains the service mails from. */
  domains: string[];
  /** For a domain the service shares with other mail: the From name must say so. */
  nameHint?: RegExp;
};

const PROVIDERS: ProviderRule[] = [
  { id: "docusign", label: "DocuSign", domains: ["docusign.net", "docusign.com"] },
  { id: "adobe_sign", label: "Adobe Acrobat Sign", domains: ["adobesign.com", "echosign.com"] },
  {
    id: "adobe_sign",
    label: "Adobe Acrobat Sign",
    domains: ["adobe.com"],
    nameHint: /\b(?:acrobat|adobe) sign\b/i,
  },
  { id: "dropbox_sign", label: "Dropbox Sign", domains: ["hellosign.com", "dropboxsign.com"] },
  { id: "dropbox_sign", label: "Dropbox Sign", domains: ["dropbox.com"], nameHint: /dropbox sign/i },
  { id: "pandadoc", label: "PandaDoc", domains: ["pandadoc.net", "pandadoc.com"] },
  { id: "signnow", label: "signNow", domains: ["signnow.com"] },
  {
    id: "zoho_sign",
    label: "Zoho Sign",
    domains: ["zohosign.com", "zohosign.eu", "zohosign.in", "zohosign.com.au"],
  },
  {
    id: "zoho_sign",
    label: "Zoho Sign",
    domains: ["zoho.com", "zoho.eu", "zoho.in"],
    nameHint: /zoho sign/i,
  },
  { id: "box_sign", label: "Box Sign", domains: ["box.com"], nameHint: /box sign/i },
  { id: "yousign", label: "Yousign", domains: ["yousign.com", "yousign.app", "yousign.fr"] },
  { id: "signeasy", label: "Signeasy", domains: ["signeasy.com"] },
  { id: "onespan_sign", label: "OneSpan Sign", domains: ["esignlive.com", "onespan.com"] },
  { id: "signwell", label: "SignWell", domains: ["signwell.com"] },
];

/** Every registered domain an e-signature notice can come from, for an indexed lookup. */
export const ESIGN_SENDER_DOMAINS: readonly string[] = [
  ...new Set(PROVIDERS.flatMap((rule) => rule.domains)),
];

const PROVIDER_DOMAINS = new Set(ESIGN_SENDER_DOMAINS);

/** Whether an address belongs to an e-signature service rather than a person. */
export function isEsignServiceAddress(address: string): boolean {
  const normalized = normalizeEmail(address);
  return !!normalized && PROVIDER_DOMAINS.has(baseDomainOf(hostOf(normalized)));
}

/** The service a message came from, or null when it is not an e-signature service's mail. */
export function esignProviderOf(
  fromEmail: string,
  fromName: string,
): { id: EsignProviderId; label: string } | null {
  const address = normalizeEmail(fromEmail);
  if (!address) return null;
  const domain = baseDomainOf(hostOf(address));
  for (const rule of PROVIDERS) {
    if (!rule.domains.includes(domain)) continue;
    if (rule.nameHint && !rule.nameHint.test(fromName)) continue;
    return { id: rule.id, label: rule.label };
  }
  return null;
}

type StatusRule = { status: EsignStatus; subject: RegExp[]; body: RegExp[] };

// The services' own fixed wording, strongest status first. Subject patterns are
// read against the subject alone; body patterns only when no subject pattern of
// any status matched.
const STATUS_RULES: StatusRule[] = [
  {
    status: "voided",
    subject: [
      /^\s*(?:envelope\s+)?voided\s*:/i,
      /^\s*(?:cancell?ed|withdrawn)\s*:/i,
      /\bhas been (?:voided|cancell?ed|withdrawn)\b/i,
    ],
    body: [
      /\b(?:envelope|document|agreement|signature request)\s+(?:has been|was)\s+(?:voided|cancell?ed|withdrawn|revoked)\b/i,
      /\bvoided (?:this|the|your) (?:envelope|document|agreement)\b/i,
      /\bcancell?ed (?:this|the) (?:signature request|envelope|document|agreement)\b/i,
    ],
  },
  {
    status: "declined",
    subject: [/^\s*declined\s*:/i, /\bdeclined to sign\b/i],
    body: [
      /\bdeclined to sign\b/i,
      /\bhas declined (?:the|this|your) (?:envelope|document|agreement|request)\b/i,
    ],
  },
  {
    status: "completed",
    subject: [
      /^\s*completed?\s*:/i,
      /^\s*document (?:completed|signed)\s*:/i,
      /\beveryone has signed\b/i,
      /\bsigned and filed\b/i,
      /\b(?:signed|completed) by all (?:parties|signers|recipients)\b/i,
      /\b(?:is|has been|was) (?:fully )?(?:completed|executed)\b/i,
      /\bfully (?:signed|executed)\b/i,
    ],
    body: [
      /\ball parties have (?:signed|completed)\b/i,
      /\beveryone has signed\b/i,
      /\b(?:signed|completed) by all (?:parties|signers|recipients)\b/i,
      /\ball (?:signers|recipients) have (?:signed|completed)\b/i,
      /\bsigned and filed\b/i,
      /\b(?:your|the|this) document has been completed\b/i,
      /\bhas been (?:fully )?executed\b/i,
    ],
  },
  {
    status: "signed",
    subject: [/^\s*(?:you signed|signed)\s*:/i, /\b(?:has|have) signed\b/i, /\byou(?:'ve| have)? signed\b/i],
    body: [/\b[A-Z][\w.'-]*(?:,? [A-Z][\w.'-]*){0,3} has signed\b/, /\byou(?:'ve| have)? (?:just )?signed\b/i],
  },
  {
    status: "reminder",
    subject: [/^\s*(?:reminder|friendly reminder|final reminder)\s*:/i],
    body: [/\b(?:still )?(?:awaiting|waiting for) your signature\b/i],
  },
  {
    status: "requested",
    subject: [
      /^\s*(?:please docusign|complete with docusign|docusign)\s*:/i,
      /\b(?:has )?requested your signature\b/i,
      /^\s*signature requested\b/i,
      /^\s*(?:please (?:review and )?sign|review and sign|action required)\s*:/i,
      /\binvited you to sign\b/i,
      /\byou(?:'ve| have) been asked to sign\b/i,
      /\bsent you .{1,120} (?:to (?:review and )?sign|for (?:your )?signature)\b/i,
    ],
    body: [
      /\bsent you (?:a|an|the|this) (?:document|agreement|envelope|contract)\b[^.\n]{0,40}\bsign\b/i,
      /\b(?:has )?requested your signature\b/i,
      /\binvited you to sign\b/i,
      /\bplease (?:review and )?sign\b/i,
      /\b(?:asks|asked|wants) you to sign\b/i,
      /\bneeds your signature\b/i,
    ],
  },
];

/**
 * A body match that describes the present, not a future or a condition: "once
 * everyone has signed", "after you sign", "if Jane declined to sign".
 */
function presentTense(text: string, pattern: RegExp): boolean {
  const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`;
  const global = new RegExp(pattern.source, flags);
  for (const match of text.matchAll(global)) {
    const before = text.slice(Math.max(0, (match.index ?? 0) - 30), match.index ?? 0);
    if (!/\b(?:once|when|after|until|as soon as|if|unless|before)\b[^.!?\n]*$/i.test(before)) {
      return true;
    }
  }
  return false;
}

function statusOf(subject: string, body: string): EsignStatus | null {
  for (const rule of STATUS_RULES) {
    if (rule.subject.some((pattern) => pattern.test(subject))) return rule.status;
  }
  for (const rule of STATUS_RULES) {
    if (rule.body.some((pattern) => presentTense(body, pattern))) return rule.status;
  }
  return null;
}

/** "Label: " prefixes a service or a mail client puts in front of the document's name. */
const SUBJECT_PREFIX =
  /^\s*(?:(?:re|fwd?|aw|wg|tr|sv|vs)\s*:|(?:completed?|declined|voided|envelope voided|cancell?ed|withdrawn|reminder|friendly reminder|final reminder|corrected|signed|you signed|please docusign|complete with docusign|docusign|please sign|please review and sign|review and sign|signature requested|signature request|document completed|document signed|action required|sign)\s*[:\-–—])\s*/i;

/** Sentence frames around a document's name, tried in order. */
const SUBJECT_SENTENCES: RegExp[] = [
  /^signature requested on (.+)$/i,
  /^.{1,120}? has requested your signature on (.+)$/i,
  /^.{1,120}? (?:sent|shared) you (.+?) (?:to (?:review and )?sign|for (?:your )?signature)\.?$/i,
  /^.{1,120}? invited you to sign (.+)$/i,
  /^you(?:'ve| have) been asked to sign (.+)$/i,
  /^everyone has signed (.+)$/i,
  /^.{1,120}? declined to sign (.+)$/i,
  /^(.+?) between .+? is signed and filed!?$/i,
  /^(.+?) (?:is|was|has been) (?:signed and filed|completed|fully signed|fully executed|signed by all parties)!?$/i,
  /^.{1,120}? has signed (.+)$/i,
];

function trimDocumentName(value: string): string {
  return value
    .replace(/^[\s"'“”‘’«»]+|[\s"'“”‘’«»!.]+$/g, "")
    .replace(/\s+/g, " ")
    .slice(0, 200);
}

/** Strip the service's prefixes and sentence frames off a subject or envelope name. */
export function esignDocumentName(raw: string): string {
  let value = raw.replace(/\s+/g, " ").trim();
  for (let i = 0; i < 6; i++) {
    const next = value.replace(SUBJECT_PREFIX, "");
    if (next === value) break;
    value = next.trim();
  }
  for (const sentence of SUBJECT_SENTENCES) {
    const match = sentence.exec(value);
    if (match?.[1]) {
      value = match[1];
      break;
    }
  }
  return trimDocumentName(value);
}

/** The envelope name a DocuSign body quotes, which survives a sender's custom subject. */
function bodyDocumentName(body: string): string {
  const quoted = /\benvelope\s+["'“‘]([^"'”’\n]{2,200})["'”’]/i.exec(body);
  return quoted ? esignDocumentName(quoted[1]) : "";
}

const ADDRESS_IN_TEXT = /[a-z0-9._%+'-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/gi;
const MAX_PARTIES = 10;

function partiesIn(texts: string[], ignore: ReadonlySet<string>): string[] {
  const parties: string[] = [];
  for (const text of texts) {
    for (const match of text.matchAll(ADDRESS_IN_TEXT)) {
      const address = normalizeEmail(match[0]);
      if (!address || ignore.has(address) || parties.includes(address)) continue;
      if (PROVIDER_DOMAINS.has(baseDomainOf(hostOf(address)))) continue;
      parties.push(address);
      if (parties.length >= MAX_PARTIES) return parties;
    }
  }
  return parties;
}

const VIA = /\s+via\s+.+$/i;

function onBehalfOf(fromName: string, providerLabel: string): string | null {
  const name = fromName.replace(/^["']|["']$/g, "").trim();
  if (!VIA.test(name)) return null;
  const person = name.replace(VIA, "").trim();
  if (!person || person.toLowerCase() === providerLabel.toLowerCase()) return null;
  return person.slice(0, 120);
}

/** Notices are short and their status sits in the first screen. */
const BODY_READ_CHARS = 6_000;

/**
 * Read one message as an e-signature notice, or null when it is not one: mail
 * from anywhere else, or a service's own marketing that reports no status.
 * `ownAddresses` (lowercased) are left out of `parties` — the mailbox's own
 * address and the company's people, who are on every notice they receive.
 */
export function parseEsignNotice(
  message: { fromEmail: string; fromName: string; subject: string; bodyText: string },
  ownAddresses: ReadonlySet<string> = new Set(),
): EsignNotice | null {
  const provider = esignProviderOf(message.fromEmail, message.fromName);
  if (!provider) return null;
  const subject = message.subject.replace(/\s+/g, " ").trim();
  // A bounded prefix keeps a forwarded thread's quoted history from deciding it.
  const body = message.bodyText.slice(0, BODY_READ_CHARS);
  const status = statusOf(subject, body);
  if (!status) return null;
  return {
    provider: provider.id,
    providerLabel: provider.label,
    status,
    document: bodyDocumentName(body) || esignDocumentName(subject),
    parties: partiesIn([subject, body], ownAddresses),
    onBehalfOf: onBehalfOf(message.fromName, provider.label),
  };
}

/** A stable key for grouping the notices of one envelope: provider plus document name. */
export function esignEnvelopeKey(notice: Pick<EsignNotice, "provider" | "document">): string {
  const name = notice.document.toLowerCase().replace(/[^a-z0-9]+/g, "");
  return `${notice.provider}:${name}`;
}

const STATUS_RANK: Record<EsignStatus, number> = {
  requested: 0,
  reminder: 1,
  signed: 2,
  completed: 3,
  declined: 4,
  voided: 4,
};

/**
 * Whether a later notice moves an envelope on. A reminder after "completed" is
 * a late email, not a reopening; a void or decline ends it whenever it comes.
 */
export function esignStatusAdvances(current: EsignStatus, next: EsignStatus): boolean {
  if (current === "declined" || current === "voided") return false;
  return STATUS_RANK[next] >= STATUS_RANK[current];
}

/** Plain words for a status, for briefings and cards. */
export function esignStatusLabel(status: EsignStatus): string {
  switch (status) {
    case "requested":
      return "sent for signature";
    case "reminder":
      return "signature still owed";
    case "signed":
      return "signed by one party";
    case "completed":
      return "completed: every party signed";
    case "declined":
      return "declined by a signer";
    case "voided":
      return "voided by the sender";
  }
}
