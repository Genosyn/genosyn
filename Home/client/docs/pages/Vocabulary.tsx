import { Callout, Code, DocLink, H2, KeyList, PageHeader, Strong } from "@/docs/Prose";

export function Vocabulary() {
  return (
    <>
      <PageHeader
        eyebrow="Reference"
        title="Vocabulary"
        lead={
          <>
            Genosyn uses a deliberate vocabulary. These words show up in the UI, the API, and the
            database — using the right one keeps the mental model crisp.
          </>
        }
      />

      <Callout kind="info" title='Don&apos;t say "task."'>
        <Strong>Task</Strong> is reserved for the future human-style project and todo manager.
        Scheduled AI work is a <DocLink to="/docs/routines">Routine</DocLink>, never a task.
      </Callout>

      <H2 id="company-and-team">Company & team</H2>
      <KeyList
        rows={[
          {
            term: "Company",
            def: "A tenant. The unit that owns AI Employees, Connections, Channels, Notes, Bases, and so on. One Genosyn install can host many.",
          },
          {
            term: "Member",
            def: "A human user inside a company. Roles: owner, admin, member. Don't say 'User' in product copy — that's reserved for the DB entity name.",
          },
          {
            term: "Team",
            def: "A named group of AI Employees — Engineering, Revenue, Ops. Managed at Settings → Teams; each employee belongs to at most one.",
          },
        ]}
      />

      <H2 id="ai-substrate">AI substrate</H2>
      <KeyList
        rows={[
          {
            term: "AI Employee",
            def: (
              <>
                A persistent AI teammate attached to a company. See{" "}
                <DocLink to="/docs/employees">AI Employees</DocLink>.
              </>
            ),
          },
          {
            term: "Soul",
            def: (
              <>
                The employee&apos;s written constitution. Markdown on{" "}
                <Code>AIEmployee.soulBody</Code>. See <DocLink to="/docs/soul">Soul</DocLink>.
              </>
            ),
          },
          {
            term: "Skill",
            def: (
              <>
                A reusable playbook. Markdown on <Code>Skill.body</Code>. See{" "}
                <DocLink to="/docs/skills">Skills</DocLink>.
              </>
            ),
          },
          {
            term: "Routine",
            def: (
              <>
                A scheduled, recurring piece of work. Cron-triggered. See{" "}
                <DocLink to="/docs/routines">Routines</DocLink>.
              </>
            ),
          },
          {
            term: "Run",
            def: (
              <>
                One execution of a Routine. The agent transcript is captured on{" "}
                <Code>Run.logContent</Code> (256 KB cap).
              </>
            ),
          },
          {
            term: "Trigger",
            def: (
              <>
                An event subscription that fires a Routine when a resource family changes — id-only
                frames, so an event routes work but never carries content. Never
                &quot;Subscription,&quot; &quot;Listener,&quot; or &quot;Hook&quot; — and a Revenue{" "}
                <DocLink to="/docs/signals">Signal</DocLink> stays a cron-evaluated query, never a
                Trigger. See <DocLink to="/docs/reactivity">Reactivity</DocLink>.
              </>
            ),
          },
          {
            term: "Run condition",
            def: (
              <>
                What must be true for a scheduled time or Trigger to start a Run, decided by
                Genosyn without the AI Model: every time, or only when a Workstream is due. A start
                with nothing due creates no Run. Set at <Strong>Settings → Start a Run</Strong>.
                Never &quot;Filter&quot; or &quot;Gate,&quot; and never a Check. See{" "}
                <DocLink to="/docs/routines#run-condition">Only when something is due</DocLink>.
              </>
            ),
          },
          {
            term: "Wakeup",
            def: (
              <>
                A timed follow-up session an AI Employee schedules for itself, with a note its
                future self reads — at most 20 pending, at most 90 days out. Never
                &quot;Reminder,&quot; &quot;Timer,&quot; or &quot;Snooze.&quot; See{" "}
                <DocLink to="/docs/reactivity">Reactivity</DocLink>.
              </>
            ),
          },
          {
            term: "Workstream",
            def: (
              <>
                A persistent state document for work spanning many Runs, maintained by the employee
                and opened into every Run brief of the Routine it binds. Never &quot;Thread&quot; or
                &quot;Epic&quot; — and &quot;Project&quot; stays reserved for the humans&apos; task
                manager. See <DocLink to="/docs/reactivity">Reactivity</DocLink>.
              </>
            ),
          },
          {
            term: "Revisit",
            def: (
              <>
                When an AI Employee next needs to look at one of its Workstreams —{" "}
                <Code>revisitAt</Code>, the one part of a Workstream Genosyn reads. It starts a
                Routine that runs only when a Workstream is due. Never &quot;Next check&quot; (a
                Check is something else), &quot;Reminder,&quot; or &quot;Due date.&quot; See{" "}
                <DocLink to="/docs/reactivity#workstreams">Reactivity</DocLink>.
              </>
            ),
          },
          {
            term: "Initiative",
            def: (
              <>
                Standing work an AI Employee proposes — evidence, case, and the exact Routine it
                wants — that exists only once a human accepts it. Never &quot;Suggestion&quot; or
                &quot;Idea&quot; — and &quot;Proposal&quot; belongs to Revision proposals. See{" "}
                <DocLink to="/docs/reactivity">Reactivity</DocLink>.
              </>
            ),
          },
          {
            term: "AI Model",
            def: (
              <>
                A brain AI Employees run on — an Anthropic or OpenAI API connection, a custom
                OpenAI-compatible endpoint, or an OpenAI subscription connection through the
                official Codex app-server. It belongs to the company and is attached to any number
                of employees; an employee can have several attached and keeps one active. While its
                service can&apos;t be reached, is failing or overloaded, or keeps every key
                rate-limited, it is <Strong>unavailable</Strong>: its work waits and carries on by
                itself once it is back — never an Error, and never a Standdown. See{" "}
                <DocLink to="/docs/models">AI Models</DocLink>.
              </>
            ),
          },
          {
            term: "Thinking level",
            def: (
              <>
                How hard an AI Model thinks before it answers — Off, Low, Medium, High, Max, and
                more on models that offer them. A Member picks one per conversation; owners set
                each AI Model&apos;s default for chat and the highest level Members may choose. It
                changes how hard the model thinks, never what the employee may do. See{" "}
                <DocLink to="/docs/models#thinking-level">Thinking levels</DocLink>.
              </>
            ),
          },
          {
            term: "Handoff",
            def: "A formal AI→AI delegation with a status workflow — open, accepted, completed, cancelled.",
          },
          {
            term: "Group chat",
            def: (
              <>
                A private Workspace conversation between a Member, the AI Employees they bring in,
                and any other Members. See{" "}
                <DocLink to="/docs/workspace-chat#group-chats">Group chats</DocLink>.
              </>
            ),
          },
          {
            term: "Group discussion",
            def: (
              <>
                A bounded, read-only exchange in which several AI Employees work one Member&apos;s
                question out together and hand back an outcome: a summary, a recommendation, open
                questions, and who does what. Never a &ldquo;meeting&rdquo; — that word belongs to{" "}
                <DocLink to="/docs/meetings">Meetings</DocLink>.
              </>
            ),
          },
        ]}
      />

      <H2 id="integration-words">Integration words</H2>
      <KeyList
        rows={[
          {
            term: "Integration",
            def: "A connector type. Static catalog defined in code under server/integrations/providers/.",
          },
          {
            term: "Connection",
            def: "One authenticated account inside an Integration. DB row, per-company.",
          },
          {
            term: "Grant",
            def: "An AI Employee's access to one resource — a Connection, a mailbox, a note, a Vault item — or to a whole section such as Finance, often at a level. Each is granted on the resource's own side, under its rules; all of one employee's Grants are listed, and can be changed in bulk, on its Settings → Access page.",
          },
          {
            term: "Phone number",
            def: "A Twilio number the company reserved and gave to one AI Employee. Owning the number is the employee's whole access to it — there is no separate Grant.",
          },
          {
            term: "Customer channel",
            def: "A Slack channel — usually a Slack Connect one — linked to one Customer. The AI Employee working it reads every message, writes notes onto that Customer's timeline, and answers from the instructions written for that channel. Not a Workspace channel, which is a conversation inside Genosyn.",
          },
          {
            term: "Genosyn Connect",
            def: "The hosted sign-in service that lets a self-hosted installation create Connections without registering its own OAuth app. Not a Connection, and not how Members log in.",
          },
          {
            term: "MCP server",
            def: "A Model Context Protocol server. Genosyn ships two built-ins (genosyn, browser) and any number of user-registered ones via the McpServer entity.",
          },
          {
            term: "Connected app",
            def: "An app such as claude.ai or ChatGPT that a Member approved, through OAuth, to use the Genosyn MCP server as them in one company. Not a Connection, which is an account inside an Integration.",
          },
        ]}
      />

      <H2 id="workspace-surfaces">Workspace surfaces</H2>
      <KeyList
        rows={[
          {
            term: "Channel / DM",
            def: "Slack-style workspace chat between humans and AI. WebSocket-backed, mentions auto-invite the employee.",
          },
          {
            term: "Notebook / Note",
            def: "Notion-style company-wide markdown knowledge base. Tree-structured, soft-deletable.",
          },
          {
            term: "Base",
            def: "Airtable-style multi-table workspace with views, comments, attachments.",
          },
          {
            term: "Pipeline",
            def: "DAG of typed nodes for deterministic glue. Distinct from a Routine — Routines are AI-driven, Pipelines are wire-driven.",
          },
          {
            term: "Project / Todo",
            def: "Tasks (the human kind). Projects hold Todos; Todos have comments. Distinct from Routines.",
          },
          {
            term: "Todo link",
            def: "A Todo's link to the record it came from or is about: an email thread, a Customer, Contact, Deal, Decision, Meeting or Run. It reads both ways and grants nothing.",
          },
          {
            term: "Pickup",
            def: "One session an AI Employee spends on a Todo. Not a Run, which belongs to a Routine, and not a Work session, which belongs to a Repository.",
          },
          {
            term: "Waiting",
            def: "An in_progress Todo paused for a customer's reply, a person, a Decision, a review, an Input request or a date. It wakes itself when that arrives.",
          },
          {
            term: "Email intake",
            def: "A Project's setting, one per Project and off by default, for which incoming email becomes its Todos, who works them and how far they may go. Only an owner or admin changes it. Not a Rule, which files and hands over mail, and not a mailbox's instructions.",
          },
          {
            term: "Trusted sender",
            def: "An address or @domain on a Project's Email intake whose mail, once the receiving server verifies it, may use the AI Employee's tools and browser. The From line alone is nothing.",
          },
          {
            term: "Work queue",
            def: "An AI Employee's queued Routine Runs and Pickups, worked one at a time per employee.",
          },
          {
            term: "Resource",
            def: "External material an employee studies — articles, ebooks, transcripts. Distinct from Notes (team-authored) and Memory (atomic facts).",
          },
          {
            term: "Chart / Dashboard",
            def: "Explore — Metabase-style BI over database integrations. Save SQL as a Chart, pin Charts onto a Dashboard.",
          },
        ]}
      />

      <H2 id="recruiting-words">Recruiting words</H2>
      <KeyList
        rows={[
          {
            term: "Opening",
            def: (
              <>
                A job or a contract the company is hiring for, posted on its careers site. Never a
                &quot;job posting,&quot; &quot;vacancy,&quot; or &quot;requisition,&quot; and
                never confused with a Routine. See <DocLink to="/docs/recruiting">Recruiting</DocLink>.
              </>
            ),
          },
          {
            term: "Application",
            def: "One person applying to one Opening: their details, resume, cover letter, answers, Scorecards and timeline. The person is the candidate.",
          },
          {
            term: "Stage",
            def: "Where an Application stands: Applied, Screening, Interview, Offer, Hired, Rejected or Withdrawn. Never a pipeline.",
          },
          {
            term: "Criteria",
            def: "What an Opening is judged on: each criterion a must have, important, or nice to have.",
          },
          {
            term: "Scorecard",
            def: "One judgment of an Application against its Opening's criteria, by a person or an AI Employee: a rating per criterion with quoted evidence, and a 0–100 score Genosyn computes.",
          },
          {
            term: "AI screener",
            def: "The AI Employee picked in Recruiting settings to score every new Application, blind to the candidate's name and contact details.",
          },
          {
            term: "Careers site",
            def: "Where people find the Openings and apply: public on Genosyn's address or the company's own domain, or internal to Members.",
          },
        ]}
      />

      <H2 id="data-room-words">Data room words</H2>
      <KeyList
        rows={[
          {
            term: "Data room",
            def: (
              <>
                A private, tracked set of documents shared with people outside the company —
                investors, a buyer, auditors, a partner — each through a personal link. Never a
                &quot;deal room&quot;, &quot;VDR&quot; or &quot;portal&quot;. See{" "}
                <DocLink to="/docs/data-rooms">Data rooms</DocLink>.
              </>
            ),
          },
          {
            term: "Guest",
            def: "One person outside the company invited to one room, through their own private link. Never a Member: Members are the company's own people.",
          },
          {
            term: "Brief",
            def: "The room's AI Employee's reading of one document: a summary, key facts, what to check before sharing it, and the folder it belongs in.",
          },
          {
            term: "Readiness review",
            def: "The room checked against what a room of its purpose usually holds. The checklist and the score are Genosyn's; the AI Employee says which documents cover each item.",
          },
          {
            term: "Question",
            def: "One guest asking about the room. Only that guest sees it and its answer, which quotes the documents they can open.",
          },
        ]}
      />

      <H2 id="support-words">Support words</H2>
      <KeyList
        rows={[
          {
            term: "Support inbox",
            def: (
              <>
                A mailbox and the addresses on it that count as support, or the whole mailbox. Mail
                it takes becomes Tickets, and the AI Employee working it goes only as far as the
                inbox allows. See <DocLink to="/docs/support">Support</DocLink>.
              </>
            ),
          },
          {
            term: "Ticket",
            def: "One customer's request: the emails both ways, internal notes, a status, a priority, a Topic and a timeline. Written #12. Never a Todo, which is the company's own work on a Project.",
          },
          {
            term: "Requester",
            def: "The customer a Ticket answers: usually whoever wrote, or the person behind a web form or a Google Group that relayed the message.",
          },
          {
            term: "Article",
            def: "An answer the company has written down. Published Articles are all an AI Employee working a Ticket can tell a customer, and every quote it uses is checked against one, word for word.",
          },
          {
            term: "Help center",
            def: (
              <>
                A company&apos;s published Articles on a public page anyone can read with no
                sign-in, once an owner or admin turns it on. See{" "}
                <DocLink to="/docs/help-center">Help center</DocLink>.
              </>
            ),
          },
          {
            term: "Saved reply",
            def: "An answer a Member writes once and inserts from the composer, with blanks such as the customer's first name filled in.",
          },
          {
            term: "Topic",
            def: "What a Ticket is about, and what follows from that: whether a reply on it may go out on its own, and who it goes to when nobody holds it yet.",
          },
        ]}
      />

      <H2 id="control-surfaces">Control surfaces</H2>
      <KeyList
        rows={[
          {
            term: "Approval",
            def: "A gate that blocks an action until a human ✓. Kinds include routine, browser_action, mcp_tool, and ad_spend.",
          },
          {
            term: "Auditor",
            def: (
              <>
                The AI Employee only owners and admins appoint to read each monthly letter to the
                board against its figures before they do. Never the letter&apos;s writer, and no
                AI Employee can appoint or replace it. Not the audit log, which records actions.
                See <DocLink to="/docs/board-letters#auditor">Letters to the board</DocLink>.
              </>
            ),
          },
          {
            term: "Budget",
            def: (
              <>
                A monthly envelope over authorized ad-spend increases, scoped to the company, one
                Connection, or one AI Employee — every applicable envelope must have headroom, and
                the tightest binds. Enforced on every spend-increasing path, approval replays
                included; never blocks a spend decrease. See{" "}
                <DocLink to="/docs/policies#ad-spend-budgets">Company policies</DocLink>.
              </>
            ),
          },
          {
            term: "Check",
            def: (
              <>
                A machine-verifiable assertion a Run must pass before it finalizes green — a
                predicate over the effects the server recorded, or a command that must exit 0 in the
                configured execution mode. Written by an operator, evaluated by the server, and
                unreachable from every MCP tool. Never a &quot;test,&quot; an &quot;assertion,&quot;
                or a &quot;gate&quot; — System Health keeps &quot;probe&quot; for its own
                diagnostics. See <DocLink to="/docs/verification">What proves a Run worked</DocLink>
                .
              </>
            ),
          },
          {
            term: "Input request",
            def: (
              <>
                Something an AI Employee needs from a person that only a person has: a one-time
                code, a step on their own device, a fact no tool can reach. The work stops at no cost
                and carries on when they come. See{" "}
                <DocLink to="/docs/input-requests">When AI needs a person</DocLink>.
              </>
            ),
          },
          {
            term: "Decision",
            def: (
              <>
                A consequential choice an AI Employee needs a human to make, with the options it
                will act on. Routine research and reversible housekeeping stay with the employee.
                A Member answers; unlike an Approval, nothing is executed on your behalf. Owners
                and admins decide which questions belong, or switch new ones off, in the stack&apos;s{" "}
                <DocLink to="/docs/decisions#settings">Settings</DocLink>.
              </>
            ),
          },
          {
            term: "Goal",
            def: (
              <>
                A measurable objective — target value, direction, optional deadline, optional owning
                AI Employee — cascading company → employee. Humans set Goals; employees read them in
                every prompt and report progress. Never &quot;OKR,&quot; &quot;KPI,&quot; or
                &quot;Target.&quot; See <DocLink to="/docs/goals">Goals</DocLink>.
              </>
            ),
          },
          {
            term: "Lesson",
            def: (
              <>
                What a failed, timed-out, <Code>off goal</Code>, or Check-failing Run teaches the
                next one: a cause and an advice, written by a restricted retrospective turn, opening
                the Routine&apos;s future Run briefs until dismissed. Never &quot;Learning,&quot;
                &quot;Insight,&quot; or &quot;Retro.&quot; See{" "}
                <DocLink to="/docs/improvement">The improvement loop</DocLink>.
              </>
            ),
          },
          {
            term: "Account fact",
            def: (
              <>
                One dated, sourced thing the company knows about a Customer, such as a contract
                signed or a renewal date, recorded by an AI Employee, kept from a teammate&apos;s
                answer, or written on the account&apos;s page. Every AI Employee with Revenue access
                reads them; a newer fact on the same subject replaces the older one. Never
                &quot;note,&quot; &quot;memory item,&quot; or &quot;insight.&quot; See{" "}
                <DocLink to="/docs/revenue#account-facts">Account facts</DocLink>.
              </>
            ),
          },
          {
            term: "Letter",
            def: (
              <>
                The monthly letter to the board: the Goal first, then what happened, what went
                wrong, and where the money went, with every number checked against figures read
                from the books. A TLDR is the frequent recap; a letter is for the owners and
                admins. Never &quot;report,&quot; &quot;digest,&quot; or &quot;newsletter.&quot;
                See <DocLink to="/docs/board-letters">Letters to the board</DocLink>.
              </>
            ),
          },
          {
            term: "Policy",
            def: (
              <>
                A company-wide rule binding every AI Employee at once: prose injected above every
                Soul, blocked recipient domains refused at the mail-send choke point, and forbidden
                tools refused at dispatch — each refusal a <Code>policy.violation</Code> audit
                event. See <DocLink to="/docs/policies">Company policies</DocLink>.
              </>
            ),
          },
          {
            term: "Revision proposal",
            def: (
              <>
                A complete replacement body an AI Employee stages for its own Soul, a Skill, or a
                Routine&apos;s brief or acceptance criteria, with a rationale and evidence Runs.
                Nothing changes until an owner/admin applies it from Decision stack → Revisions. See{" "}
                <DocLink to="/docs/improvement">The improvement loop</DocLink>.
              </>
            ),
          },
          {
            term: "Standdown",
            def: (
              <>
                A revocable stop on all AI work at company, employee, or Routine scope, placed by an
                owner or admin. The exact inverse of a Waiver — imposed
                rather than earned, broad rather than narrow — and distinct from{" "}
                <Code>Routine.enabled</Code>, which stays the ordinary switch. Never
                &quot;pause,&quot; &quot;hold,&quot; &quot;suspend,&quot; or &quot;freeze.&quot; See{" "}
                <DocLink to="/docs/standdowns">Standdowns</DocLink>.
              </>
            ),
          },
          {
            term: "Waiver",
            def: (
              <>
                One approval gate switched off for an AI Employee that earned it — browser submits
                for the employee, or gated ticks for one Routine. Proposed by the eligibility sweep
                through the Approvals inbox; revoked automatically by any Run that failed, timed
                out, graded off goal, or failed a required Check. Never &quot;trust score,&quot;
                &quot;tier,&quot; or &quot;level.&quot; See{" "}
                <DocLink to="/docs/autonomy">Earned autonomy</DocLink>.
              </>
            ),
          },
          {
            term: "Audit event",
            def: "Append-only log of every consequential action. Used for after-the-fact review and the activity feed.",
          },
          {
            term: "Journal",
            def: "Append-only diary an employee writes about their own work. AI-only writes; humans read.",
          },
          {
            term: "Notification",
            def: "An item in the inbox — mention, approval needed, run failed, etc.",
          },
        ]}
      />
    </>
  );
}
