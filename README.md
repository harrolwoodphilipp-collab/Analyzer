# Match Analyzer: setup

1. Get a key: sign up at https://www.api-football.com (free plan: 100 requests/day). Copy your API key from the dashboard.
2. Upload this folder to a new GitHub repository (all files, including the `public` folder).
3. Go to https://railway.app, choose New Project, Deploy from GitHub repo, and pick your repository.
4. In the Railway service open Variables and add:
   - `API_FOOTBALL_KEY` = your key
   - `DEEP_STATS` = `false` (optional: turns off corners and cards to save API requests)
5. In Settings, Networking, click Generate Domain. Open the link and type two teams.

Notes
- One full analysis uses about 20 requests (about 8 with DEEP_STATS=false). Results are cached for 6 hours, so repeating a search costs nothing.
- Type the home team first. Injuries and odds appear only if the match is upcoming in the API-Football schedule.
- Free plans may restrict seasons or leagues. If you see an API error, read the message shown on the page.
- I could not test live calls from my environment, so if something fails, send me the error text.
