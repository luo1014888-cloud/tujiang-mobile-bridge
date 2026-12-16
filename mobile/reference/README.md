# Mobile reverse-engineering reference

These files are the method map and analysis notes from the two user-supplied dylibs used to identify the NanFeng selectors and original file hashes. The original binaries are not modified or bundled here.

The helper checks the runtime method signatures before installing any hook. If the installed NanFeng build differs from the analyzed build, the helper must remain disabled until the method map is revalidated.
