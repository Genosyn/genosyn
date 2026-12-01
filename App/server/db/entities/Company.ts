import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn } from "typeorm";

@Entity("companies")
export class Company {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({ type: "varchar" })
  name!: string;

  @Column({ type: "varchar", unique: true })
  slug!: string;

  @Column({ type: "varchar" })
  ownerId!: string;

  /**
   * The durable company purpose used to ground AI Employee onboarding and
   * future company-wide recommendations. Empty keeps existing companies fully
   * valid until a Member adds the profile from onboarding or Settings.
   */
  @Column({ type: "text", default: "" })
  mission!: string;

  /** The future state the company is working toward. See {@link mission}. */
  @Column({ type: "text", default: "" })
  vision!: string;

  /**
   * The IANA time zone (`Europe/Berlin`) this company's Routine schedules are
   * read in, so "every weekday at 9" means 9 AM there. Empty means *server
   * time* — the process's own clock, which is what every Routine used before
   * this column existed — so an existing company behaves exactly as it did
   * until someone picks a zone. Of the schedules only Routines follow it;
   * Pipelines, recurring invoices and Revenue Signals keep their own clocks.
   * Finance's invoice and estimate figures count days on it too
   * (`shared/documentDays.ts`). Names are validated at the API
   * (`lib/timeZone.ts`), never trusted from a client.
   */
  @Column({ type: "varchar", default: "" })
  timezone!: string;

  /** When enabled, browser members must keep at least one 2FA method enrolled. */
  @Column({ type: "boolean", default: false })
  requireTwoFactor!: boolean;

  /** Automatically assign ready Proactive starters unless an admin switches this off. */
  @Column({ type: "boolean", default: true })
  proactiveAutoSetup!: boolean;

  /**
   * System-owned initialization and assignment tombstones, encoded as
   * { version: 1, assignments: Record<string, string> }. Starter instructions
   * remain on their native MailRule and Routine rows; this records which
   * responsibilities have already been assigned so customization, pauses,
   * and deletions are not overwritten by later automatic setup.
   */
  @Column({ type: "text", default: "" })
  proactiveDefaultsJson!: string;

  /**
   * Whether AI Employees may raise new Decisions. On by default. Turning it
   * off hides and refuses `request_decision`; Decisions already waiting stay
   * answerable, and Approvals, email reviews and work reviews are untouched —
   * those are system gates, not Decisions. See `services/decisionStackSettings.ts`.
   */
  @Column({ type: "boolean", default: true })
  decisionStackEnabled!: boolean;

  /**
   * The Decision stack's instructions, written by an owner or admin: every
   * new Decision is checked against them before it is stacked. Null follows
   * the current default text in `shared/decisionStackInstructions.ts`; an
   * empty string is a deliberate "no instructions".
   */
  @Column({ type: "text", nullable: true })
  decisionStackInstructions!: string | null;

  /**
   * The Reviewer: the company AI Model that checks what AI Employees tell
   * people — a channel post, a question for the Decision stack — and grades
   * their Runs. Null means automatic, the most capable connected model. See
   * `services/reviewerModel.ts`.
   */
  @Column({ type: "varchar", nullable: true })
  reviewerModelId!: string | null;

  @CreateDateColumn()
  createdAt!: Date;
}
