-- 0032: review email like Mendel's: attached copy, payments table, review button, DocuSign + portal (return only)
update email_templates set subject = '{Filing} for {client}', body = 'Dear {client},

Your {filing} is ready to be filed.

{attachment}

Before we file, please review the payments below and make sure we have the correct information on file:

{payments}

{button}

If anything has changed, you can update the bank account or payment method on that page.

{docusign}

It is our pleasure to serve you, and please do not hesitate to contact us if you have any questions.

Sincerely,
Mendel Schapira, CPA', updated_at = now() where kind = 'review';
