# Meta export fixture

`your_activity_off_meta_technologies.json` has the shape of the file Meta puts in an export under `apps_and_websites_off_of_facebook/`. Every business in it is made up. No real export was used to write it.

It has 8 businesses and 30 events. 1 name is written the way Meta escapes non-ASCII text, 1 event has no timestamp, and 1 business is listed twice.

The tests zip it on the fly with `tests/helpers/zip.ts`, so no binary is committed.
