import { dateTimeColumnType } from "./columnTypes.js";
import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
} from "typeorm";

/** Where an Account fact came from; its `sourceId` names the record. */
export type AccountFactSourceKind =
  | "email"
  | "decision"
  | "run"
  | "todo"
  | "conversation"
  | "member";

/**
 * An **Account fact** — one dated, sourced thing the company knows about a
 * Customer: "Master services agreement: fully signed by both sides", true as
 * of the day the signature notice arrived, from that email thread.
 *
 * What one AI Employee learned about a customer used to stay in its own Run;
 * the next employee, or its own next Run, asked again. Facts are shared: every
 * employee with Revenue access reads them where it works (`services/accountFacts.ts`).
 *
 * A newer fact on the same subject supersedes the older one, which stays as
 * history (`supersededAt`, `supersededById`); deleting the newer one puts the
 * older one back. Facts are evidence, never authority: each says when it was
 * true and where it came from, so a reader can judge whether it still is.
 *
 * Vocabulary: an **Account fact**, never a Note (Activities own that), a
 * Memory item (an employee's own), a Field (custom fields own that) or
 * Evidence (Revenue field evidence owns that).
 */
@Entity("account_facts")
// An account's current sheet: its facts not yet superseded.
@Index(["companyId", "customerId", "supersededAt"])
// What changed this week, for every employee's brief.
@Index(["companyId", "createdAt"])
export class AccountFact {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({ type: "varchar" })
  companyId!: string;

  /** The Customer (the account record) this fact is about. */
  @Column({ type: "varchar" })
  customerId!: string;

  /** What the fact is about, as written ("Master services agreement"). */
  @Column({ type: "varchar" })
  subject!: string;

  /** `subject` lowercased with its spacing collapsed: how a newer fact finds the one it supersedes. */
  @Column({ type: "varchar" })
  subjectKey!: string;

  /** The fact itself, in a sentence or two. */
  @Column({ type: "text" })
  body!: string;

  /** When the fact was true at its source — the email's date, the answer's time. */
  @Column({ type: dateTimeColumnType })
  observedAt!: Date;

  @Column({ type: "varchar" })
  sourceKind!: AccountFactSourceKind;

  /** The email thread, Decision, Run, Todo or conversation; the Member for `member`. */
  @Column({ type: "varchar", nullable: true })
  sourceId!: string | null;

  /** A short human label for the source, written by the server. */
  @Column({ type: "varchar", default: "" })
  sourceLabel!: string;

  /** The AI Employee that recorded it; null when a Member did. */
  @Column({ type: "varchar", nullable: true })
  recordedByEmployeeId!: string | null;

  /** The Member who recorded it, or whose answer it came from. */
  @Column({ type: "varchar", nullable: true })
  recordedByUserId!: string | null;

  @Column({ type: dateTimeColumnType, nullable: true })
  supersededAt!: Date | null;

  /** The newer fact on the same subject that replaced this one. */
  @Column({ type: "varchar", nullable: true })
  supersededById!: string | null;

  @CreateDateColumn()
  createdAt!: Date;

  @UpdateDateColumn()
  updatedAt!: Date;
}
