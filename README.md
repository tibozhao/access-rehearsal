# Access Rehearsal

**Rehearse the route. Not just the room.** Access Rehearsal is a pre-event accessibility planning tool for organizers, built for the AWS Amplify Your Ideas hackathon’s Social Good track. It tests an ordered guest journey, shows where a condition breaks it, and turns the result into a staff walkthrough checklist.

**Live demo:** https://main.d1jgwojy508694.amplifyapp.com/

**Harbor Hall is fictional.** A confirmed result means the engine found a route under the entered conditions using links recorded as confirmed. It is not a finding about a real venue, accessibility certification, or an evacuation plan.

The app runs as static HTML, CSS, and vanilla JavaScript, including offline from `file://`. All **32 automated tests** pass with `node --test engine.test.mjs roundtrip.test.mjs return-ui.test.mjs`.

![Access Rehearsal — rehearsing a step-free route when the lift is out](screenshot.png)

### Return journey rehearsal

Access Rehearsal can rehearse the way home as well as the outbound trip. In the fictional demo, the outbound leg is confirmed but the return is blocked, with the lift lobby shown as the last switch point. Details are labeled documented, assumption, or unknown; this is a deterministic demonstration, not live venue data. Try the hosted demo at [Access Rehearsal](https://main.d1jgwojy508694.amplifyapp.com/). To load the return preset, append `?return=demo` to the app URL. Invalid presets show a notice.

## Try the 90-second rehearsal

The three **Rehearsal cards** present the working, lift-outage, and Lobby check-in scenarios. Click through the storyline to see **Confirmed → Blocked → Conditional**.

With **Step-free** selected, a lift outage leaves the Entrance reachable but makes **Entrance → Check-in** the first failed leg. Moving **Check-in** to the **Lobby** restores the full trip. Marking the **Exit door** as **Unverified** makes the final leg conditional: staff need to verify the door before relying on that route.

## 60-second manual demo

| Time | Show | Say |
| --- | --- | --- |
| 0–10s | Select **Try the rehearsal**. Keep **Step-free** selected. | “A guest needs the whole trip to work, not just the event room. Check-in starts on the mezzanine.” |
| 10–23s | Tick **Lift unavailable**. | “The Entrance is still reachable. Entrance to Check-in is the first failed leg. An isolated route downstairs doesn’t make the guest’s trip complete.” |
| 23–36s | Move **Check-in location** to **Lobby**. | “Move the service instead of asking the guest to work around the outage. The full step-free trip is restored.” |
| 36–48s | Change **Exit door** to **Unverified**. | “The final Restroom-to-Exit leg is now conditional. A path exists, but staff need to verify that door.” |
| 48–60s | Show the **Route receipt**, then **Print checklist**. | “The comparison comes from the route engine. Staff get a specific door to check and updated directions for Lobby check-in.” |

For a second demo, reset, move check-in to the Lobby, and use the directed link editor to add a queue barrier to **Entrance → Lobby**. The engine should use the **Side corridor** instead. Remove the barrier or change the reverse link independently to demonstrate directionality.

## Run locally

Put all six files in the same directory. Open `index.html` directly in a current browser to run offline. No installation, build step, CDN, web font, API, analytics or service worker is required. The rehearsal is held in memory; reloading or closing the page discards edits.

To preview the hosted execution path, optionally run a local static server:

```sh
python3 -m http.server 8000
```

Then visit `http://localhost:8000/`.

## Deploy on AWS Amplify Hosting

1. Zip `index.html`, `styles.css`, `app.js`, and `engine.js` together, with `index.html` at the ZIP root, not inside a containing directory. The README and tests are not required at runtime.
2. In the AWS Amplify console, create a Hosting app using the **Deploy without Git** / manual deployment option. Enter an app and branch name, then upload the ZIP as a manual deployment artifact.
3. Open the generated HTTPS URL. Reset and run the 60-second demo to verify the deployment. There is no framework, build command, backend, custom domain, or rewrite rule to configure.

**Cost target: $0 for a small demo if eligible.** Hosting usage can be covered by applicable AWS Free Tier allowances or credits when your account is eligible and the usage stays within them. This is not a perpetual free-hosting guarantee: account plans, credit expiry, pricing and usage matter. Check current AWS Amplify Hosting pricing and your Billing console before deployment; monitor usage and remove the hosted app when it is no longer needed. Local `file://` use incurs no AWS hosting charges.

## Architecture and routing rules

- **`engine.js`** is a pure ES module. `createVenue()` returns a fresh directed graph. `makeItinerary()` resolves the six ordered stops. `evaluateJourney()` returns the selected path, best distinct alternative, local state, sequence reachability and first failed leg. `inspectLink()` provides structured blockers and verification issues.
- **`app.js`** owns UI state, SVG rendering, route comparison, and print output. When hosted, it imports the ES module. For `file://`, where browsers generally block module imports, the classic script uses a marked, verbatim engine factory. When changing the factory, copy the entire `createEngine()` function from `engine.js` into the marked block in `app.js`. The test suite checks exact parity.
- **`index.html` and `styles.css`** provide the static interface and print layout. The map is a schematic: link selection and individual leg views are controls outside the SVG, and the itinerary supplies the textual equivalent.
- Each graph link is a directed arc. A reverse direction exists only if it is explicitly seeded. Door edits and barriers apply to one directed link; taking the lift out of service affects all lift-dependent links.
- Each leg uses Dijkstra with a lexicographic cost: usable links only, then the fewest unverified links, then the lowest seeded travel cost. The best alternative is found by excluding each selected link in turn and rerunning the search. It may share part of the selected route. A diagnostic pass for failures reports blockers on one otherwise connected directed path; it never treats that diagnostic path as usable.
- The receipt compares the current run against an unedited venue run using the **same selected profile**. A downstream leg can have a valid route in isolation without being reachable in sequence. The receipt and timeline distinguish the two.

## Honest limitations

- This is a fictional tabletop rehearsal, not accessibility certification, a real navigation service, or an evacuation plan. The exit is an ordinary event departure door.
- Low-vision friendly and Quiet route are simple filters for recorded markings and quiet links. They do not also impose Step-free constraints. These profiles are not comprehensive models of individual needs.
- The schematic is not to scale. Travel costs are modeled, not measured. The demo does not capture door force, gradients, turning space, lighting quality, sensory conditions over time, or actual lift reliability. Confirm a real route with venue staff and people who will use it.
- Hosted use requires loading the static files. For dependable offline use, save the files together and open `index.html` locally; no offline cache for the hosted URL is implied.

## Tests

With Node.js 18 or later, from the project directory:

```sh
node --test engine.test.mjs
```

Tests exercise the seeded trip, lift outage, first failed leg, Lobby relocation, conditional exit, one-way traversal, alternate route ordering, direction-specific barriers, profile constraints, and offline engine parity.

For a browser smoke check, run the demo both from disk and from the hosted URL. Tab through the controls, test the narrower layout with the scrollable map, verify that changes are announced by a screen reader, and open print preview to confirm that only the current staff checklist is printed.