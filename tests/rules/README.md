# Database rules tests

Tests `database.rules.json` against the local Realtime Database emulator (project `demo-campusloop`;
the `demo-` prefix means it never contacts a real Firebase project). Needs Node and Java.

```bash
cd tests/rules
npm install
npm test
```

Each journey repeats the exact paths, shapes and queries used by `wwwroot/js/*.js`. "ui" cases are what the
app really does and must be allowed; "attack" cases must be denied.
