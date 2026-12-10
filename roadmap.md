# FieldIQ AI roadmap

See the [README](README.md) for the implemented workflow and current limitations.

| Planned work | Acceptance criteria |
| --- | --- |
| Organization-admin onboarding and CSV import | Preview employee and catalog rows, report duplicates and invalid rows, and record the import result. Until the UI is available, use [manual onboarding](docs/development.md#company-onboarding). |
| Installable mobile app shell | Open the app without a connection, use a scoped catalog cache, queue visits, and sync each visit once on reconnection. Show cache freshness and protect account data on shared devices. |
| Doctor visit timeline and field planning | Show scoped visit history, samples, materials, orders, and open follow-ups, with a shortcut to capture the next visit. |
| Pricing exception review | Let authorized managers trace incomplete PTR coverage to the booked report and its original evidence. |
| Pilot workflow measurement | Evaluate review time and correction rates with fictional notes, test representative devices and languages, and measure pricing coverage and sync reliability. |

Field-workflow references include [Veeva Vault CRM](https://www.veeva.com/products/crm-suite/crm/) and [Salesforce Life Sciences engagement workflows](https://trailhead.salesforce.com/content/learn/modules/life-sciences-cloud-for-customer-engagement/execute-and-capture-engagements).
