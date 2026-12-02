# Glossary

- **Contact account**. A macOS address book represented by a Contacts framework container, such as On My Mac or a synced account. `accountId` is the container identifier returned as `id` by `list-contact-accounts`.
- **Default container**. The contact account chosen by macOS for a new LOCAL contact when `accountId` is omitted.
- **LOCAL contact ID**. The handle that identifies one LOCAL contact for read and delete. List and search expose it as `url` and `uid`, and the read and delete tools receive it as `contactUrl`.
