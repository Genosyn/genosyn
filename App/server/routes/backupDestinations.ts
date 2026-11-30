import { Router } from "express";
import { z } from "zod";
import { requireAuth, requireMasterAdmin } from "../middleware/auth.js";
import { validateBody, validateParams } from "../middleware/validate.js";
import {
  createDestination,
  deleteDestination,
  listDestinations,
  serializeDestination,
  testDestination,
  updateDestination,
  DestinationInput,
} from "../services/backupDestinations.js";
import { plannedCopyRetries } from "../services/backupCopyRetry.js";
import { config } from "../../config.js";

/**
 * Install-wide backup *destination* endpoints — where completed archives are
 * mirrored off-box (a mounted NAS path, an SFTP target, or an SMB share). Not
 * company-scoped, matching the backups router: a backup spans every company's
 * data, and these rows hold SFTP / SMB credentials, so access is gated to
 * master admins (the instance-operator surface) exactly like the backups +
 * admin routers.
 */
export const backupDestinationsRouter = Router();
backupDestinationsRouter.use(requireAuth);
backupDestinationsRouter.use(requireMasterAdmin);
backupDestinationsRouter.use((_req, res, next) => {
  if (config.security.multiTenant) {
    return res.status(409).json({
      error:
        "Built-in archive destinations are unavailable in shared SaaS mode. Use your platform backup service for Postgres and shared storage.",
    });
  }
  next();
});

const sftpAuthMode = z.enum(["password", "key"]);

const createSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    kind: z.enum(["local", "sftp", "smb"]),
    enabled: z.boolean().optional(),
    // local
    path: z.string().max(4096).optional(),
    // sftp + smb
    host: z.string().max(255).optional(),
    port: z.number().int().min(1).max(65535).optional(),
    username: z.string().max(255).optional(),
    remoteDir: z.string().max(4096).optional(),
    password: z.string().max(4096).optional(),
    // sftp
    authMode: sftpAuthMode.optional(),
    privateKey: z.string().max(65536).optional(),
    passphrase: z.string().max(4096).optional(),
    // smb
    share: z.string().max(255).optional(),
    domain: z.string().max(255).optional(),
    encrypt: z.boolean().optional(),
  })
  .superRefine((val, ctx) => {
    const req = (field: keyof typeof val, label: string, kindLabel: string) => {
      const v = val[field];
      if (typeof v !== "string" || !v.trim()) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${label} is required for ${kindLabel}`,
          path: [field],
        });
      }
    };

    if (val.kind === "local") {
      if (!val.path || !val.path.trim()) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "A filesystem path is required for a local destination",
          path: ["path"],
        });
      }
      return;
    }

    if (val.kind === "smb") {
      // remoteDir stays optional — an empty one just means the share root.
      req("host", "Host", "an SMB destination");
      req("share", "Share", "an SMB destination");
      req("username", "Username", "an SMB destination");
      if (!val.password) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "A password is required for an SMB destination",
          path: ["password"],
        });
      }
      return;
    }

    // sftp
    req("host", "Host", "an SFTP destination");
    req("username", "Username", "an SFTP destination");
    req("remoteDir", "Remote directory", "an SFTP destination");
    const mode = val.authMode ?? "password";
    if (mode === "password" && !val.password) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "A password is required for password auth",
        path: ["password"],
      });
    }
    if (mode === "key" && !val.privateKey) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "A private key is required for key auth",
        path: ["privateKey"],
      });
    }
  });

// Update leaves `kind` fixed and every field optional — omitted secrets keep
// whatever is already stored (see buildConfig in the service).
const updateSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  enabled: z.boolean().optional(),
  path: z.string().max(4096).optional(),
  host: z.string().max(255).optional(),
  port: z.number().int().min(1).max(65535).optional(),
  username: z.string().max(255).optional(),
  remoteDir: z.string().max(4096).optional(),
  authMode: sftpAuthMode.optional(),
  password: z.string().max(4096).optional(),
  privateKey: z.string().max(65536).optional(),
  passphrase: z.string().max(4096).optional(),
  share: z.string().max(255).optional(),
  domain: z.string().max(255).optional(),
  encrypt: z.boolean().optional(),
});

backupDestinationsRouter.get("/", async (_req, res) => {
  const rows = await listDestinations();
  const retries = await plannedCopyRetries();
  res.json(rows.map((row) => serializeDestination(row, retries.get(row.id) ?? null)));
});

backupDestinationsRouter.post("/", validateBody(createSchema), async (req, res, next) => {
  try {
    const body = req.body as z.infer<typeof createSchema>;
    const row = await createDestination(body as DestinationInput, req.userId ?? null);
    res.json(serializeDestination(row));
  } catch (err) {
    next(err);
  }
});

const idParams = z.object({ id: z.string().min(1).max(64) });

const GONE = "This destination no longer exists.";

backupDestinationsRouter.put(
  "/:id",
  validateParams(idParams),
  validateBody(updateSchema),
  async (req, res, next) => {
    try {
      const body = req.body as z.infer<typeof updateSchema>;
      const row = await updateDestination(req.params.id, body);
      if (!row) return res.status(404).json({ error: GONE });
      res.json(serializeDestination(row));
    } catch (err) {
      next(err);
    }
  },
);

backupDestinationsRouter.delete("/:id", validateParams(idParams), async (req, res, next) => {
  try {
    const ok = await deleteDestination(req.params.id);
    if (!ok) return res.status(404).json({ error: GONE });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

/**
 * Test a destination: write a small file there and delete it again. Always a
 * 200 when the destination exists, whatever the test found — the result is
 * what the page shows beside the destination: `ok`, `message` (the
 * destination's own reason when it failed), `stillFailing` (the test passed,
 * but copies of real backups there are still failing) and `testedAt`.
 */
backupDestinationsRouter.post("/:id/test", validateParams(idParams), async (req, res, next) => {
  try {
    const result = await testDestination(req.params.id);
    if (!result) return res.status(404).json({ error: GONE });
    res.json(result);
  } catch (err) {
    next(err);
  }
});
