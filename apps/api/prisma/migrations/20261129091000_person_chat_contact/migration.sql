-- Chat leads (A-054): a person reachable only in a Messenger / Instagram chat may have neither phone nor e-mail.
ALTER TABLE "persons" ADD COLUMN "reachable_by_chat" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "persons" DROP CONSTRAINT "persons_contact_chk";
ALTER TABLE "persons" ADD CONSTRAINT "persons_contact_chk"
  CHECK ("phone_e164" IS NOT NULL OR "email" IS NOT NULL OR "reachable_by_chat");
