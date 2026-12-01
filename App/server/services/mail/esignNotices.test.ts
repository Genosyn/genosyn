import assert from "node:assert/strict";
import { test } from "node:test";
import {
  esignDocumentName,
  esignEnvelopeKey,
  esignProviderOf,
  esignStatusAdvances,
  isEsignServiceAddress,
  parseEsignNotice,
} from "./esignNotices.js";

const own = new Set(["owner@seller.test"]);

function notice(fromEmail: string, fromName: string, subject: string, bodyText: string) {
  return parseEsignNotice({ fromEmail, fromName, subject, bodyText }, own);
}

test("a DocuSign request and its completion are one envelope, ending completed", () => {
  const requested = notice(
    "dse@eumail.docusign.net",
    "Steven Turner via Docusign",
    "Complete with Docusign: Vendor Agreement.docx",
    "Steven Turner sent you a document to review and sign.\nREVIEW DOCUMENT\nSteven Turner\nniamh.bennett@reseller.test\nOwner Person,\nComplete with Docusign: Vendor Agreement.docx\nThank You,",
  );
  assert.ok(requested);
  assert.equal(requested.provider, "docusign");
  assert.equal(requested.status, "requested");
  assert.equal(requested.document, "Vendor Agreement.docx");
  assert.deepEqual(requested.parties, ["niamh.bennett@reseller.test"]);
  assert.equal(requested.onBehalfOf, "Steven Turner");

  const completed = notice(
    "dse@eumail.docusign.net",
    "Steven Turner via Docusign",
    "Completed: Complete with Docusign: Vendor Agreement.docx",
    "Your document has been completed\nVIEW COMPLETED DOCUMENT\nSteven Turner\nniamh.bennett@reseller.test\nAll parties have signed the envelope 'Complete with Docusign: Vendor Agreement.docx'.\nowner@seller.test",
  );
  assert.ok(completed);
  assert.equal(completed.status, "completed");
  assert.equal(completed.document, "Vendor Agreement.docx");
  assert.deepEqual(completed.parties, ["niamh.bennett@reseller.test"], "own addresses are left out");
  assert.equal(esignEnvelopeKey(requested), esignEnvelopeKey(completed));
});

test("a sender's custom DocuSign subject keeps the envelope together", () => {
  const requested = notice(
    "dse_na2@docusign.net",
    "Danielle, Gwin via Docusign",
    "Enterprise Order Form - CLEAN (002)_11.18.26",
    "Danielle, Gwin sent you a document to review and sign. Review Document Danielle, Gwin dgwin@buyer.test Owner Person, Please review.",
  );
  const completed = notice(
    "dse_na2@docusign.net",
    "Danielle, Gwin via Docusign",
    "Completed: Enterprise Order Form - CLEAN (002)_11.18.26",
    "Your document has been completed View completed document Danielle, Gwin dgwin@buyer.test All parties have signed the envelope 'Enterprise Order Form - CLEAN (002)_11.18.26'.",
  );
  assert.equal(requested?.status, "requested");
  assert.equal(requested?.document, "Enterprise Order Form - CLEAN (002)_11.18.26");
  assert.equal(requested?.onBehalfOf, "Danielle, Gwin");
  assert.equal(completed?.status, "completed");
  assert.deepEqual(completed?.parties, ["dgwin@buyer.test"]);
  assert.equal(esignEnvelopeKey(requested!), esignEnvelopeKey(completed!));
});

test("DocuSign declines and voids end the envelope", () => {
  assert.equal(
    notice("dse@docusign.net", "Pat via Docusign", "Declined: Order Form", "Pat Lee declined to sign.")
      ?.status,
    "declined",
  );
  assert.equal(
    notice(
      "dse@docusign.net",
      "Pat via Docusign",
      "Voided: Order Form",
      "The envelope has been voided by the sender. Reason: wrong pricing.",
    )?.status,
    "voided",
  );
  assert.equal(esignStatusAdvances("completed", "reminder"), false);
  assert.equal(esignStatusAdvances("declined", "completed"), false);
  assert.equal(esignStatusAdvances("requested", "completed"), true);
});

test("Adobe Acrobat Sign, Dropbox Sign and PandaDoc wording", () => {
  const adobeRequest = notice(
    "adobesign@adobesign.com",
    "Adobe Acrobat Sign",
    'Signature requested on "Master Services Agreement"',
    "Jane Roe (jane@buyer.test) has requested your signature on Master Services Agreement. Review and sign.",
  );
  assert.equal(adobeRequest?.provider, "adobe_sign");
  assert.equal(adobeRequest?.status, "requested");
  assert.equal(adobeRequest?.document, "Master Services Agreement");
  assert.deepEqual(adobeRequest?.parties, ["jane@buyer.test"]);
  assert.equal(adobeRequest?.onBehalfOf, null);

  const adobeDone = notice(
    "adobesign@adobesign.com",
    "Adobe Acrobat Sign",
    "Master Services Agreement between Seller and Buyer is Signed and Filed!",
    "Attached is a final copy of Master Services Agreement. jane@buyer.test",
  );
  assert.equal(adobeDone?.status, "completed");
  assert.equal(adobeDone?.document, "Master Services Agreement");

  const dropboxRequest = notice(
    "noreply@mail.hellosign.com",
    "Dropbox Sign",
    "Jane Roe has requested your signature on MSA.pdf",
    "Jane Roe (jane@buyer.test) has requested your signature. Once everyone has signed, you'll receive a copy.",
  );
  assert.equal(dropboxRequest?.provider, "dropbox_sign");
  assert.equal(dropboxRequest?.status, "requested", "a future 'everyone has signed' is not completion");
  assert.equal(dropboxRequest?.document, "MSA.pdf");

  const dropboxDone = notice(
    "noreply@mail.hellosign.com",
    "Dropbox Sign",
    "Everyone has signed MSA.pdf",
    "jane@buyer.test and you have signed.",
  );
  assert.equal(dropboxDone?.status, "completed");
  assert.equal(esignEnvelopeKey(dropboxRequest!), esignEnvelopeKey(dropboxDone!));

  const panda = notice(
    "docs@pandadoc.net",
    "PandaDoc",
    "Document completed: Proposal for Buyer",
    "Proposal for Buyer has been completed by all recipients.",
  );
  assert.equal(panda?.provider, "pandadoc");
  assert.equal(panda?.status, "completed");
  assert.equal(panda?.document, "Proposal for Buyer");
});

test("one party's signature is not completion", () => {
  const signed = notice(
    "adobesign@adobesign.com",
    "Adobe Acrobat Sign",
    'Jane Roe has signed "Master Services Agreement"',
    "Jane Roe has signed. Waiting for the other parties.",
  );
  assert.equal(signed?.status, "signed");
  assert.equal(signed?.document, "Master Services Agreement");
});

test("marketing from a service's domain, and lookalikes from elsewhere, read as nothing", () => {
  assert.equal(
    notice(
      "marketing@docusign.com",
      "Docusign",
      "Your signature, backed by the law",
      "Signature requests made easy. Learn how agreements get done faster.",
    ),
    null,
  );
  assert.equal(
    notice(
      "trial@docusign.com",
      "Docusign",
      "You're halfway through your trial",
      "Keep sending documents for eSignature.",
    ),
    null,
  );
  assert.equal(
    notice(
      "attacker@evil.test",
      "DocuSign",
      "Completed: Order Form",
      "All parties have signed the envelope 'Order Form'.",
    ),
    null,
    "a display name proves nothing",
  );
  assert.equal(
    notice(
      "mail@adobe.com",
      "Adobe",
      "Completed: your Creative Cloud order",
      "Your order has been completed.",
    ),
    null,
    "a broad parent domain needs the service's name",
  );
  assert.equal(esignProviderOf("adobesign@adobe.com", "Adobe Acrobat Sign")?.id, "adobe_sign");
});

test("document names lose the services' prefixes and sentence frames", () => {
  assert.equal(esignDocumentName("Re: Fwd: Completed: Please DocuSign: Order.pdf"), "Order.pdf");
  assert.equal(esignDocumentName("You've been asked to sign 'NDA 2026'"), "NDA 2026");
  assert.equal(esignDocumentName("Jane declined to sign Order Form"), "Order Form");
  assert.equal(isEsignServiceAddress("dse@eumail.docusign.net"), true);
  assert.equal(isEsignServiceAddress("jane@buyer.test"), false);
});
