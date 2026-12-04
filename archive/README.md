# archive/

`index.single-file.html` is a byte-for-byte copy of the app's front end as ONE file (`index.html`), taken at commit `2dce7d2`
(all six test suites passing: 1,018 checks) -- the last version before `index.html` was broken up into separate CSS / JS files.
It is a reference of a board known to work. **Never edit it.** The same state is tagged in git: `git show single-file-index:index.html`.

To run the test suites against it instead of the current `index.html`:

    APP_FILE=archive/index.single-file.html npm run verify:all

(each suite's test server answers `/` with that file). Compare behaviour by running the same suite on both.
