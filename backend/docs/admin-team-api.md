# Admin team API (P4 Step 2) — contract for the admin UI

Everything here is enforced by the server. The UI may use `permissions` from `GET /api/admin/me` to show or hide buttons, but a hidden button is never the protection.

Base path: `/api/admin` (team + my account) and `/api/auth` (sign-in, change password). All admin calls send `Authorization: Bearer <token>`.

All errors look like `{ "success": false, "message": "plain sentence", "code": "SOME_CODE" }`. Show `message` to the person; branch on `code`.

## Roles in one line

`owner` (everything, including team), `manager` (everything operational and refunds, no team), `staff` (front desk: no refunds, same-day cancel only, no revenue figures). The full table is in `admin-roles.md`. An old account with no saved role counts as `owner`.

## Common error codes (any admin route)

| Status | `code` | Meaning | What the UI should do |
|---|---|---|---|
| 401 | – | Not signed in, token expired, account switched off, or signed out elsewhere | Go to the login page |
| 403 | `FORBIDDEN` | The role may not do this | Show the message; do not retry |
| 403 | `OUT_OF_SCOPE` | Allowed in general but not for this item (e.g. staff cancelling a booking that is not today) | Show the message |
| 403 | `PASSWORD_CHANGE_REQUIRED` | The account is still on a temporary password | Send the person to the "choose a new password" screen |

## Sign-in and first password change

`POST /api/auth/login` `{ "email", "password" }` → 200 `{ success, token, admin: { id, name, email, role, mustChangePassword? } }`

* `admin.mustChangePassword: true` is present **only** when the person is on a temporary password. Then the token works for nothing except the account routes below. Show only the "choose a new password" screen.
* 403 `TEMP_PASSWORD_EXPIRED` (after a correct password): the temporary password was not used within 7 days. Tell them to ask an owner for a new one. No token is returned.
* 401 "Invalid email or password" and 429 (too many tries) are unchanged.

`POST /api/auth/change-password` `{ "currentPassword", "newPassword" }` → 200 `{ success, message, token }`

* Works while `mustChangePassword` is true. The temporary password can be typed as `currentPassword`. The new password must follow the password rules (12+ characters, not common, not containing the e-mail or name) and cannot be the same as the old one → 400 otherwise.
* On success the old token and the temporary password stop working. **Replace the stored token with the returned `token`** and go on to the normal screens. A fresh `GET /api/admin/me` will now show `mustChangePassword: false` and the real permissions.

## My account (any signed-in admin, also while the password is temporary)

`GET /api/admin/me`

```json
{
  "success": true,
  "admin": { "id": "…", "name": "Mia Member", "email": "mia@example.com", "role": "manager",
             "mustChangePassword": false, "lastLoginAt": "2026-12-15T09:00:00.000Z", "passwordChangedAt": "2026-12-14T10:00:00.000Z" },
  "permissions": ["dashboard.view", "bookings.view", "payments.refund", "…"]
}
```

While `mustChangePassword` is true, `permissions` is just `["account.self"]`. Permission names are listed in `admin-roles.md`.

`POST /api/admin/me/sign-out-everywhere` → 200 `{ success, message, token }`. Ends every other session of this account; **store the returned `token`** (the one in use stops working).

## Team management (owner only)

Every route below returns 403 `FORBIDDEN` for manager and staff.

### List — `GET /api/admin/team`

```json
{
  "success": true,
  "activeOwners": 2,
  "roles": ["owner", "manager", "staff"],
  "admins": [
    { "id": "…", "name": "Olive Owner", "email": "olive@example.com", "role": "owner", "roleSaved": true,
      "active": true, "mustChangePassword": false, "tempPasswordExpiresAt": null,
      "lastLoginAt": "…", "passwordChangedAt": "…", "createdAt": "…",
      "createdBy": null, "disabledAt": null, "disabledBy": null }
  ]
}
```

* `roleSaved: false` = an older account with no role stored; it is treated as `owner`. Saving a role on it (PUT) makes it explicit.
* `mustChangePassword: true` + `tempPasswordExpiresAt` = invited but has not chosen a password yet (show "Invite pending", and "expired" when the date has passed).
* Passwords and hashes are never returned.

### Add — `POST /api/admin/team`

Body: `{ "name": "Mia Member", "email": "mia@example.com", "role": "manager" }` (all three required; the person cannot pick their own password; extra fields are ignored).

→ **201**

```json
{
  "success": true,
  "message": "Admin added. Give them the temporary password now: it is shown only this once and cannot be looked up later.",
  "admin": { "…same shape as a list item…" },
  "temporaryPassword": "Ab3d-Xk9m-Pq2r-Tn7w",
  "temporaryPasswordExpiresAt": "2026-12-22T09:00:00.000Z"
}
```

**Show-once rule for the UI:** display `temporaryPassword` in a clear dialog with a copy button and a warning that it will not be shown again; never put it in the URL, local storage, logs or analytics; clear it from memory when the dialog closes. The reply has `Cache-Control: no-store`.

Errors: 400 `INVALID_NAME` (2–80 characters), `INVALID_EMAIL`, `INVALID_ROLE`; 409 `EMAIL_TAKEN` (any capitals).

### Change name / role — `PUT /api/admin/team/:id`

Body: `{ "role": "staff" }` and/or `{ "name": "New Name" }`. → 200 `{ success, message, admin }`. A role change takes effect on the person's next request without signing them out.

Errors: 400 `INVALID_NAME` / `INVALID_ROLE` / `NOTHING_TO_CHANGE`; 400 `CANNOT_CHANGE_OWN_ROLE` (ask another owner; your own *name* may be changed); 409 `LAST_OWNER` (make another owner first); 404 unknown id.

### Switch off / on — `POST /api/admin/team/:id/deactivate` and `/activate`

→ 200 `{ success, message, admin }`. Switching off signs the person out at once and blocks sign-in; nothing is deleted and the account can be switched back on. Repeating either call is harmless.

Errors: 400 `CANNOT_DISABLE_SELF`; 409 `LAST_OWNER`; 404.

### New temporary password — `POST /api/admin/team/:id/reset-password`

For a forgotten password or an expired invitation. → 200 `{ success, message, admin, temporaryPassword, temporaryPasswordExpiresAt }` (same show-once rule). The old password stops working, all their sessions end, a sign-in lock is lifted, and they must choose a new password at the next sign-in.

Errors: 400 `USE_CHANGE_PASSWORD` (for your own account use change-password); 404.

### Lift a sign-in lock — `POST /api/admin/team/:id/unlock`

After 5 wrong passwords an account is locked for a while. → 200 `{ success, message }`. 404 if unknown.

## Suggested screens (for the UI work)

1. **Login**: if the reply has `mustChangePassword`, go straight to "Choose a new password" (no other navigation).
2. **Choose a new password**: current (temporary) password + new password, show the 400 `message` on a weak password.
3. **Team** (owners only; hide the menu item when `permissions` lacks `team.view`): table from `GET /team`, buttons Add / Change role / Switch off or on / New temporary password / Unlock. Disable the buttons on your own row for role change, switch off and reset.
4. After any 403 `FORBIDDEN` simply show the message; after 401 go to login.

## First owner and recovery (server side only, not an API)

* **First owner**: at startup, only when the admin list is completely empty, one `owner` is created from `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD` (no defaults; the password must pass the password rules). That owner must change the password at first sign-in. It never runs once any admin exists.
* **Recovery command** (run by whoever operates the server, with `MONGODB_URI` set in that shell): `node scripts/adminRecovery.js <command>`

| Command | What it does |
|---|---|
| `status` | Read-only list of accounts, saved role, the role that counts, the planned change for old role names, and which accounts need manual review |
| `fix-legacy-roles [--admin-as=manager\|staff] [--confirm-superadmin-to-owner]` | `admin` → `manager` (or `staff`). `superadmin` → `owner` **only** with `--confirm-superadmin-to-owner`, after checking the mapping in `status`. Unknown values are flagged `NEEDS MANUAL REVIEW` and not changed |
| `restore-owner --email=<address> [--even-if-owner-exists]` | Make an account an active owner (refused while an active owner exists unless told otherwise) |
| `issue-temp-password --email=<address>` | New one-time temporary password, printed once in the terminal |

Everything is a **dry run** unless you add `--apply --confirm-database=<the database name the command shows>`. It never deletes or creates accounts, never prints the database address or any password hash, and each change is written to the activity log as `(server command)`.
