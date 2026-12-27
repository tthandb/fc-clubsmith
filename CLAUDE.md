# FC Clubsmith

A Chrome and Edge extension (Manifest V3) for EA's FC Ultimate Team web app. It solves Squad Building Challenges (SBCs) from the player's own club, does the daily ones in one go, hands in cards for Streamlined SBCs, shows market prices on cards, protects locked players, sorts Unassigned and shows club insights.

It is modelled on FUTGenie 3.3.0 (called "the original" below), with all code written new. Everything runs in the browser: no account, no server, no tracking.

Current version: 1.8.1. Earlier names: SBC Squad Helper (up to 1.7.1) and Squadsmith (1.8.0). The code still says `SquadHelper`, `squadHelper.*` and `sqh-`: renaming the `localStorage` keys would wipe everyone's settings and locked players.

## Get it running

Plain JavaScript and one stylesheet. No package manager, no dependency, and nothing to build before loading it.

1. Open `chrome://extensions` or `edge://extensions` and switch on Developer mode.
2. "Load unpacked", and pick the `extension` folder (the one holding `manifest.json`, not its parent).
3. Open the web app and sign in. "FC Clubsmith" appears in EA's menu, "Auto Complete" inside each challenge.
4. After a code change: reload the extension, then refresh the EA page.

`python main.py` checks the files and packs them into `dist/` as a zip for sharing. It needs Python 3 only.

Switch off other squad tools on that page, so two of them don't change the same squad.

## Rules to keep

These are decisions, not accidents. Do not change them without asking the owner.

- **Never buys, bids, lists, quick sells or opens packs.** Players to buy are only shown. The person buys them by hand.
- **Nothing is spent without a preview and a tap on Apply.** Submitted cards are gone for good. A single squad is submitted only when the person switched that on.
- **Squads are submitted once.** An unclear answer is never followed by a second try, which could spend a second squad. Points submissions are sent again only after EA's own count shows the first did not land.
- **Stop when EA says so.** Codes 426, 429, 458, 494, 512 and 521 stop the job. The one exception is described under "When EA refuses".
- **Keep the pauses.** Every SBC request goes through `takeTurn()` in `ea.js`. Never send requests side by side.
- **Prices come from EA only.** fut.gg's terms forbid automated access, FUTBIN blocks it, and other tools' servers are not ours to use.
- **No data leaves the browser.** There is no `fetch` in the code. Never log names, e-mail, tokens, account numbers or coins.
- **Never read sign-in data.**
- **Do not copy the original's code, logos or name** into this project.

EA's rules do not allow tools that automate the web app. Users run it at their own risk.

## Files

Scripts load in the order listed in `manifest.json`, in the page's own world (`"world": "MAIN"`), because they need EA's page objects. Each file is one function that puts one object on `window`. Later files may use earlier ones, not the other way round.

| File in `extension/src/` | Object | What it does |
| --- | --- | --- |
| `log.js` | `SquadHelperLog` | Problem log: up to 800 lines from 3 days, cleaned of private data, saved only on request |
| `solver.js` | `SquadHelperSolver` | Squad rules, rating, chemistry, card costs, solver. Pure logic, no page access |
| `store.js` | `SquadHelperStore` | Settings and everything remembered, in `localStorage` under `squadHelper.*` |
| `ea.js` | `SquadHelperEA` | **The only file that asks EA for anything or changes cards and squads** |
| `ui.js` | `SquadHelperUI` | Elements (`h`), windows, switches, messages, progress |
| `origins.js` | `SquadHelperOrigins` | Which cards come from SBCs or rewards, and what an SBC costs |
| `prices.js` | `SquadHelperPrices` | Price labels on EA's cards, automatic look-ups |
| `layout.js` | `SquadHelperLayout` | Grid and Wide |
| `points.js` | `SquadHelperPoints` | Picks cards for Streamlined SBCs. Pure logic |
| `streamlined.js` | `SquadHelperStreamlined` | Options and solution for Streamlined SBCs |
| `main.js` | `SquadHelper` | Buttons on EA's screens, panel, previews, applying and submitting, shortcuts |
| `helper.css` | | All styles; class names start with `sqh-` |

The shapes of a player, slot, requirement and challenge are described at the top of `solver.js`.

## How it works

1. `start()` in `main.js` runs every 700 ms. It waits until EA's page is ready, adds missing buttons with `put()` (marked `data-sqh`), and lets `prices.js` and `layout.js` hook into EA's views.
2. `EA.screen()` tells what is open: `squad`, `set`, `points`, `unassigned` or something else.
3. A button calls `job()`, which runs one job at a time and turns an error into a message and a log line.
4. `solveAndShow()` loads the club, gets the challenges (`workFor()`), solves each one without using a card twice, and opens the Solution Preview (`showSolutions()`).
5. `applySolutions()` places the squads, checks EA's own rating and verdict, and submits if asked.

EA's services answer through observables. Always wait with `once(observable, ms, name, extra)` in `ea.js`: it has a time limit and writes the log line. Wrap reads of EA's objects in `attempt(fn, fallback)`, since EA changes them without notice.

EA objects used most: `services.SBC`, `services.Item`, `services.Club`, `repositories.Item`, `UTSBCSetEntity`, `UTSBCChallengeEntity`, `UTItemView`.

### When EA refuses

`explain()` in `ea.js` turns an answer into a `LimitError` (stop everything) or a `PlainError`.

EA also gives 512 and 521 for one single SBC while everything else works; the reason is unknown. So `load()` asks up to 3 times with growing pauses, then marks the error `passing`. Solve Dailies leaves that SBC out and names it. When a second SBC is refused too, it stops. 426 and 429 are never tried again.

### Solver

The original solves on its own server, so its method is unknown and this one is new. It starts from cheap cards, swaps cards and positions, accepts worse squads less and less often, restarts 12 times (28 with more than two rules) and keeps the cheapest squad that meets every rule, within 20 seconds. Rules it does not know are named and refused, never guessed.

- Rating: `floor(round(sum + every rating's excess over the average) / 11)`, always divided by 11.
- Chemistry steps: club 2, 4, 7; league 3, 5, 8; nation 2, 5, 8. At most 3 per player, 0 out of position. Icons, heroes and other special cards use EA's loaded profiles.
- Requirement scopes: 0 at least, 1 at most, 2 exactly. "Player quality" is about the whole squad, "player level" counts players.
- `solveCost()`: price or rating, times 1.5 for special and 1.25 for tradeable cards. A player to buy costs 3 times the price plus 5,000, so owned cards go first.
- "No TOTW" leaves out rarity 3 unless the challenge asks for it. Special cards a challenge requires are allowed even with "Allow Special Players" off, but no more than it asks for.

### Players to buy

Owned cards go first. The list of players comes from EA (91 per request, 30 requests per challenge at most). Everyone to buy is looked up on the market before the squad is shown, and sold-out ones are replaced (30 look-ups per solve at most). These squads are placed, never submitted; "Use bought players" puts the bought cards in later. Not used in dailies.

### Dailies

Sets with one challenge that EA refreshes. Without a choice, those that refresh within 24 hours. They have their own solve options. Streamlined SBCs go last, because points can be made of any cards.

### Streamlined SBCs

Cards are handed in for points. EA's type is `ONE_CLICK_CHALLENGE`, its page `UTOneClickSBCWorkAreaViewController`.

- Points of a card: `sbsScore`, or `gradingScore` when missing.
- Rules on rating, nation, club, league and rarity are read here; for any other rule EA is asked which cards fit.
- Left out: loans, limited use, locked, active squad, cards in other SBC squads.
- Best value goes in first, then about 140 cards around the cut-off are compared exactly.
- "Low to high" keeps high cards in the club, "Mix" uses cost alone, "Fewest cards" keeps the number down.
- Handed in 30 at a time (EA's setting `ONE_CLICK_SBC_SUBMIT_LIMIT` wins), 1.25 s apart.
- Cards to buy go on a shopping list and are used first once bought.

### Prices on cards

`prices.js` wraps EA's `UTItemView.render`, so every player and manager gets a label.

| Label | Meaning |
| --- | --- |
| 12,500 | cheapest offer found, or EA's average until it was looked up |
| Extinct | nobody sells it |
| ~185,000 or SBC | an SBC card, with a rough cost of doing that SBC |
| Rewards | an objective or season card |

- A look-up searches the market, then again below the cheapest offer, 3 searches at most.
- Cards on the screen are looked up one at a time, 1.5 to 2.8 s apart, 200 an hour at most, and again after 30 minutes. After a refusal it rests 60 minutes.
- EA only gives prices for the platform the account plays on. PC and Console are kept apart.
- EA lists only running SBCs and objectives. Cards from older ones read "Extinct" until the person sets them by clicking the label on the opened card.

### Grid and Wide

Classes `sqh-grid` and `sqh-wide` on the page, styles in `helper.css`. Grid also raises `UTClubViewModel.numItemsPerPage` from 20 to 90. EA parks the closed Subs and Res rows below the pitch, so their price labels are hidden until opened.

## Numbers and where they come from

"0x..." is the byte position of the function in the original's `inject.js` (version 3.3.0). The package holds only scripts, so these are not machine code addresses.

| What | Value | Source |
| --- | --- | --- |
| rating options | 45 to 99 | `_sanitizeSolveOptions` 0x6FF6B |
| gold, silver from | 75, 65 | `_buildInsightsData` 0x1E3779 |
| chemistry steps | see above | `_buildChemistryProfilesPayload` 0xE3CE5 |
| submissions shown | 90 an hour, 300 a day | `updateSBCHubSessionTracker` 0x11CF85 |
| limit codes for SBCs | 426, 429, 512 | `_isSBCSoftbanResponse` 0x76201 |
| limit codes for the market | 429, 458, 494, 512, 521 | `_MARKET_LIMIT_CODES` 0x8CDCE |
| gap between SBC requests | 900 ms | `_sbcCooldownWait` 0x11FB68 |
| loading a set | 3 tries, 1000 ms gap, 700 and 1400 ms extra | `_requestChallengesForSet` 0x11F6B7 |
| opening a challenge | 3 tries, 800 and 1600 ms extra | `_loadChallengeEntity` 0x1205A0 |
| saving a squad | 3 tries, 1500 ms apart | `_saveChallengeWithRetry` 0x75843 |
| wait for a submit answer | 45 s | `_submitChallengeWithRetry` 0x76437 |
| next challenge of a set | 1200 ms | `applySBCSetSolutions` 0x77ED1 |
| same challenge again | 3500 ms | 0x125874 |
| next daily | 2000 ms | `onApplyClicked` 0x2921B1 |
| most repeats | 50 | `addSBCChallengesViewControls` 0xDC29D |
| chemistry reload before submitting | up to 12 s | `setupSBCSubmitChallengeHook` 0x10AA85 |
| checks before submitting | completed, expired, untradeable, not owned | `_preflightChallengeSubmit` 0x74E28 |
| moving items | 20 s plus 250 ms each, 60 s at most | `_eaWriteResponseTimeoutMs` 0x1425FA |
| where Organise sends cards | club, transfer list, storage | `runOneClickOrganise` 0xE69D9 |
| club players per request | 200 | `fillItemRepository` 0xF2EF9 |
| players to buy per request | 91 | `_GALLERY_PAGE_SIZE` 0x146FFA |
| lowest price | 3 searches | `searchLowestPriceVia3Searches` 0x8A88C |
| pause before an automatic search | 1500 to 2800 ms | `_transferDelays` 0x142863 |
| Streamlined: which ones | type or points target | `_isStreamlinedChallenge` 0xC27FB |
| Streamlined: cards per submission | 30 | `_streamlinedSubmitLimit` 0xC286A |
| Streamlined: pause | 1250 ms | `_submitStreamlinedItems` 0xC3D44 |
| Streamlined: did it land | EA's count is read again | `_streamlinedBatchLanded` 0xC4A79 |
| shortcuts | Escape, Space, Alt+Q | `shortcutRegistry` 0x1A6B73, `quickAccessTab` 0x928E6 |

From EA's public web app script `compiled_2.js` (build 11502): the rating formula (`UTSquadEntity._calculateRating` 0xC7A3D), chemistry (`UTSquadChemCalculatorUtils` 0xC46FF) and how rules are read (`UTSBCChallengeEntity.isRequirementMet` 0x6CF42).

Everything else (solver weights, restarts, the 200 searches an hour, how long prices are kept, 2 refused SBCs before stopping) is our own estimate and may be tuned.

## Not built

- Buying players automatically. This one is on purpose.
- "Recycle" in Unassigned and "Submit to SBC" from a player's page, which the original has for Streamlined SBCs.
- More than one copy of a player to buy for a Streamlined SBC (the original allows 10).
- Duplicates that are not players stay in Unassigned.

## Checking a change

`python main.py --self-test result.json` loads the extension in a hidden Chrome or Edge and tries the panel, the squad solver and the card picking for points. `python main.py --screenshot panel.png` saves a picture of the panel.

That test has no EA page. It does **not** cover reading the club, placing, submitting, dailies or prices. An earlier preview with a made-up EA page and 57 checks was removed on the owner's request; version 1.7.1 passed all of them. Placing and submitting have only partly been confirmed on a signed-in account, so test by hand too, with cheap cards:

1. The page loads, "FC Clubsmith" is in the menu, and Problem Log shows no `error` line.
2. Solve a cheap SBC with "Submit right after applying" off. EA's rating and chemistry must match the preview.
3. A locked player and the active squad are never used.
4. Solve Dailies: the preview comes first, and no card is used twice.
5. A Streamlined SBC with a small number under "Points to submit".
6. Prices show on the pitch, in lists and on an opened card. Try with Grid and Wide on and off.
7. "Cancel" works in the middle of a job.

`solver.js` and `points.js` never touch the page, so they are the easiest to test on their own.

When someone reports a problem, ask for the log: FC Clubsmith, "Problem Log", "Save as file". It names the open screen, each answer from EA with its code, and the line where an error happened.

## Conventions

- Raise the version in both `extension/manifest.json` and `VERSION` in `extension/src/log.js`. They must match.
- Plain, short wording for everything a user reads. Say what happened and what to do next.
- A comment says why, not what.
- New settings get a default in `SETTINGS` in `store.js`; a saved value of another type is ignored.
- Update this file when behaviour, numbers or files change.

## Releasing

1. Raise the version (see Conventions), update `.github/release-notes.md` if needed, and commit.
2. Tag that commit with the same version and push the tag: `git tag v1.8.1`, then `git push origin v1.8.1`.
3. GitHub runs `.github/workflows/release.yml`: it packs the extension and publishes the release with the zip. It stops if tag and version differ.

## Other files

- `mechanics.json`: the numbers above in a form Craft Anything reads. Change it together with the code.
- `README.md`: for people who use the extension. Keep it short.
- `LICENSE`: MIT. Only add code that may be shared under it.
- `CREDITS.md`: what was adapted from where.
- `main.py`: packing and the quick test.
