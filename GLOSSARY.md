# Glossary

- **Contact account**. A macOS address book represented by a Contacts framework container, such as On My Mac or a synced account. `accountId` is the container identifier returned as `id` by `list-contact-accounts`.
- **Default container**. The contact account chosen by macOS for a new LOCAL contact when `accountId` is omitted.
- **LOCAL contact ID**. The handle that identifies one individual LOCAL contact. List and search expose it as `url` and `uid`. Read, update and delete receive the complete individual ID as `contactUrl`.
- **Replacement selector**. The existing email address or phone number passed as `replaceEmail` or `replacePhone` to identify one labelled entry. The corresponding `email` or `phone` supplies the new value, and the entry retains its label.
