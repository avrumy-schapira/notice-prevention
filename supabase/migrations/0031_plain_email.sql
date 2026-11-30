-- 0031: review / update emails read like a typed email from Mendel: the return is ready, then the payments
update email_templates set subject = '{Filing} for {client}', body =
'Dear {client},

Your {filing} is ready to be filed.

Before we file, please review the payment information below and make sure we have the correct details on file:

{payments}

{button}

You can also update the bank account or payment method on that page if anything has changed.

{attachment}

It is our pleasure to serve you, and please do not hesitate to contact us if you have any questions.

Sincerely,
Mendel Schapira, CPA', updated_at = now()
where kind = 'review';

update email_templates set body =
'Dear {client},

There is one update to the payment information we sent you:

{payments}

{button}

Please do not hesitate to contact us if you have any questions.

Sincerely,
Mendel Schapira, CPA', updated_at = now()
where kind = 'update';
