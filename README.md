# StayFinder: .NET backend exercise (candidate brief)

**Time: 30 minutes.** AI coding tools are allowed and encouraged.

You have a working **frontend** for a small hotel-booking product. Right now it talks to an
in-browser **mock API**. Build the **real backend in ASP.NET Core** so the page works with mock mode **off**.

## Before the interview (please check these the day before)

- [ ] .NET 8 SDK or later installed: `dotnet --version`
- [ ] `dotnet new web -n Hello && cd Hello && dotnet run` starts, and you can open the URL it prints in a browser
- [ ] `dotnet add package Microsoft.EntityFrameworkCore.Sqlite` succeeds, so NuGet access works
- [ ] Your IDE (Visual Studio / Rider / VS Code) is ready, and your AI tool is open and logged in
- [ ] `frontend/index.html` opens in your browser and shows hotels in mock mode

**Using a chat-based AI (no coding agent)?** Ask it for a single-file Minimal API (`Program.cs`) so you only
copy-paste one file, and paste in `API_CONTRACT.md` as context.

## Quick start (do this first, ~5 min)

1. `dotnet new web -n StayFinder.Api` (or `webapi`), on .NET 8 or later.
2. Copy `frontend/*` into `wwwroot/` and add `app.UseDefaultFiles(); app.UseStaticFiles();`.
   The page and the API then share an origin, so you **don't need CORS**.
3. Use **SQLite** with EF Core (`Microsoft.EntityFrameworkCore.Sqlite`) and seed data on startup with `EnsureCreated()`.
   SQL Server/LocalDB is fine if it's already installed. Don't spend time on setup.
4. Run the app, open it in a browser, untick **In-browser mock API**, set the base URL to your app's URL,
   and click **Test connection**. The **HTTP request log** on the right shows every call.

## What to build

The 3 **core** endpoints in [`API_CONTRACT.md`](API_CONTRACT.md):

| | Endpoint | Used by |
|---|---|---|
| Query | `GET /api/hotels` | hotel search grid |
| Query | `GET /api/hotels/{id}/availability` | "See rooms" panel |
| Mutation | `POST /api/reservations` | "Book now" dialog |

The happy path is search → see rooms → book → the room's "Left" count goes down.

Requirements:
- Match the contract's JSON shapes (camelCase, `yyyy-MM-dd` dates).
- Validate on the server and return `ProblemDetails`. The page shows field errors under the inputs.
- Return **409** when the room type is sold out for the selected dates.

`frontend/mock-api.js` implements the same contract in JavaScript. Use it as the reference for any edge case.

## Stretch goals (only if you finish early)

1. Honour the `Idempotency-Key` header on `POST /api/reservations`.
2. `GET /api/reservations` and `POST /api/reservations/{id}/cancel` (the "My reservations" tab).
3. One test.

After the 30 minutes we'll walk through your code together: the design, the SQL, and what you'd change.
