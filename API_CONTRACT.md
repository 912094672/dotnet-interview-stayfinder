# StayFinder API contract (v1)

- Base path `/api`, JSON only, **camelCase** property names.
- Dates are `yyyy-MM-dd` strings (`DateOnly`). Timestamps are ISO-8601 UTC strings.
- Enum values are **strings** (`"Confirmed"`, not `1`).
- Money is a JSON number (USD).
- Errors are RFC 7807 `ProblemDetails`. Validation errors (400) include `errors`, keyed by field name:

```json
{ "title": "One or more validation errors occurred.", "status": 400,
  "errors": { "guestEmail": ["guestEmail is not a valid email address."] } }
```

ASP.NET Core's `Results.ValidationProblem(...)` or `[ApiController]` produce this shape for you.

---

# Core (required)

## 1. `GET /api/hotels?q=&city=&page=&pageSize=` (query)

| Param | Notes |
|---|---|
| `q` | optional, case-insensitive *contains* match on hotel name |
| `city` | optional, case-insensitive exact match |
| `page` | default 1, must be ≥ 1 |
| `pageSize` | default 10, must be between 1 and 50 |

Sorted by name. **200**
```json
{ "items": [ { "id": 1, "name": "Harborview Suites", "city": "Seattle", "starRating": 4, "minPrice": 189.00 } ],
  "page": 1, "pageSize": 6, "totalCount": 11 }
```
`minPrice` is the cheapest nightly rate among the hotel's room types. It is `null` when the hotel has no room types, and that hotel is **still returned**.

## 2. `GET /api/hotels/{hotelId}/availability?checkIn=&checkOut=&guests=` (query)

The stay runs from `checkIn` (inclusive) to `checkOut` (exclusive), so 7 May → 9 May is 2 nights.

Validation (400): `checkIn` must be today or later, `checkOut` must be after `checkIn`, and the stay can be at most 30 nights.
`guests` must be between 1 and 10 and defaults to 1. **404** if the hotel doesn't exist.

**200**
```json
{ "hotelId": 1, "hotelName": "Harborview Suites", "checkIn": "2026-12-04", "checkOut": "2026-12-06",
  "nights": 2, "guests": 2,
  "rooms": [ { "roomTypeId": 1, "name": "Standard King", "capacity": 2, "nightlyRate": 189.00,
               "totalPrice": 378.00, "available": 3 } ] }
```
- `available` is the number of rooms of this type that are free on **every** night of the stay:
  `totalRooms − max(confirmed bookings on any single night)`. It is never negative.
- Return all room types for the hotel, sorted by `nightlyRate`.

## 3. `POST /api/reservations` (mutation)

Header: `Idempotency-Key: <uuid>`. The UI always sends it; honouring it is a stretch goal.

```json
{ "hotelId": 1, "roomTypeId": 2, "checkIn": "2026-12-04", "checkOut": "2026-12-06",
  "guests": 2, "guestName": "Ada Lovelace", "guestEmail": "ada@example.com" }
```

| Status | When |
|---|---|
| **201** + `Reservation` body | booked |
| **400** | `guestName` is required (100 chars max), `guestEmail` must be valid, the same stay rules as availability apply, and `guests` can't exceed the room's capacity |
| **404** | the hotel or room type doesn't exist, or the room type isn't in that hotel |
| **409** `title: "Sold out"` | no room of this type is free on every night of the stay |

The server computes `totalPrice` as `nightlyRate × nights`.

### `Reservation` resource
```json
{
  "id": "6f1c2e8a-3c4b-4b7e-9a51-2a0d6b1f9e10",
  "confirmationCode": "SF7KQ2MX",
  "hotelId": 1, "hotelName": "Harborview Suites",
  "roomTypeId": 2, "roomTypeName": "Double Queen",
  "checkIn": "2026-12-04", "checkOut": "2026-12-06", "nights": 2, "guests": 2,
  "guestName": "Ada Lovelace", "guestEmail": "ada@example.com",
  "totalPrice": 438.00,
  "status": "Confirmed",
  "createdAt": "2026-11-27T18:03:11.123Z",
  "cancelledAt": null,
  "version": "cnY6MTAz"
}
```
For the core task, `version` can be any string. It's only used by the stretch cancel endpoint.

---

# Stretch (only if you finish early)

### S1. Idempotency
If a `POST /api/reservations` arrives with an `Idempotency-Key` that was already used, return **201** with the
**original** reservation and do not create a second one.

### S2. `GET /api/reservations?email=&status=&page=&pageSize=` (query)
Lists a guest's reservations, newest first. `email` is required (case-insensitive). `status` is optional: `Confirmed` or `Cancelled`.
**200** returns the paged envelope of `Reservation`. **400** if `email` is missing.

### S3. `POST /api/reservations/{id}/cancel` (mutation)
Body: `{ "version": "<version from the last read>" }`

| Status | When |
|---|---|
| **200** + updated `Reservation` (new `version`, `status: "Cancelled"`) | cancelled |
| **404** | unknown id |
| **409** | `version` doesn't match the current row (optimistic concurrency) |
| **422** | already cancelled, or today is on or after `checkIn` |
