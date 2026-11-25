ALTER TABLE "sender_accounts"
  RENAME COLUMN "smtp_username" TO "smtp_username_encrypted";

ALTER TABLE "sender_accounts"
  ALTER COLUMN "smtp_username_encrypted" TYPE TEXT;
