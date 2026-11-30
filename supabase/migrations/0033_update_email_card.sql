-- 0033: only the review email (from Mendel) uses the typed look; the update email goes back to the regular wording
update email_templates set body =
'Dear {client},

One update to the payments in our email:

{payments}

{pay_yourself}

Please click below to confirm it, or to change the bank account or payment method.

{button}

Thank you,
Schapira CPA, P.C.', updated_at = now()
where kind = 'update';
