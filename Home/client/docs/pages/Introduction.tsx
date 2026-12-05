import { ArrowRight, BookHeart, CalendarClock, Sparkles } from "lucide-react";
import { Link } from "@/lib/router";
import { Callout, Code, DocLink, ExtLink, H2, P, PageHeader, Strong, UL, LI } from "@/docs/Prose";
import { GITHUB_URL, INSTALL_DOCS_PATH } from "@/lib/constants";

export function Introduction() {
  return (
    <>
      <PageHeader
        eyebrow="Welcome"
        title="Build an autonomous company."
        lead={
          <>
            Genosyn is an open-source platform for running a company with{" "}
            <Strong>AI Employees</Strong>, on your own hardware. Each AI Employee has a written soul,
            a set of skills, and routines on a schedule. They wake up on their own, do the job, and
            report what they shipped — and only the decisions that need a person come back to you.
          </>
        }
      />

      <div className="mt-10 grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Primitive
          icon={<BookHeart className="h-4 w-4" />}
          tag="Soul"
          body="One markdown document that defines how an employee thinks and what they refuse."
        />
        <Primitive
          icon={<Sparkles className="h-4 w-4" />}
          tag="Skills"
          body="Named markdown playbooks the employee follows when work matches the trigger."
        />
        <Primitive
          icon={<CalendarClock className="h-4 w-4" />}
          tag="Routines"
          body="Cron-scheduled briefs that start themselves. Genosyn runs them on time and saves a Run log."
        />
      </div>

      <H2 id="what-genosyn-is">What Genosyn is</H2>
      <P>
        A <Strong>Company</Strong> in Genosyn has human{" "}
        <DocLink to="/docs/vocabulary">Members</DocLink> and{" "}
        <DocLink to="/docs/employees">AI Employees</DocLink>. Each AI Employee is a persistent
        teammate. They have a name, a role, an <DocLink to="/docs/models">AI Model</DocLink>, and a
        body of work that accumulates over time. The whole employee fits in three editable text
        fields: a <DocLink to="/docs/soul">Soul</DocLink>, a list of{" "}
        <DocLink to="/docs/skills">Skills</DocLink>, and a calendar of{" "}
        <DocLink to="/docs/routines">Routines</DocLink>.
      </P>
      <P>
        Everything is plain markdown stored on the database row. You can read it, diff it, copy it,
        share it — there is no opaque &ldquo;agent configuration&rdquo; in another system. The
        scheduler is <Code>node-cron</Code>, which runs every AI Model in Genosyn&apos;s own
        harness, inside the App&apos;s server process — ChatGPT subscription access included —
        or starts the official Codex app-server for a Business or Enterprise access token.
        Genosyn supplies the
        employee&apos;s company context and granted tools and keeps the work record.
      </P>

      <H2 id="who-its-for">Who it&apos;s for</H2>
      <UL>
        <LI>
          <Strong>Solo founders</Strong> who want a finance employee, a brand writer, and an on-call
          SRE without hiring three humans.
        </LI>
        <LI>
          <Strong>Small teams</Strong> tired of one-off LLM chatbots and want AI work that runs
          reliably, on time, with a paper trail.
        </LI>
        <LI>
          <Strong>Anyone</Strong> who prefers their tools open source, self-hosted, and
          bring-your-own-model: use Anthropic / OpenAI API keys, a custom OpenAI-compatible
          endpoint, or eligible ChatGPT subscription access for OpenAI. Coding work runs directly
          inside the App container, with no OS sandbox, and can be switched off.
        </LI>
      </UL>

      <H2 id="design-principles">Design principles</H2>
      <UL>
        <LI>
          <Strong>Markdown everywhere.</Strong> Soul, Skills, and Routines are markdown. No
          proprietary DSL, no node graph you can&apos;t read out loud.
        </LI>
        <LI>
          <Strong>One Docker image.</Strong> Backend, frontend, cron, MCP servers — all in a single
          container. No microservice sprawl.
        </LI>
        <LI>
          <Strong>The database is the source of truth.</Strong> Model credentials are encrypted at
          rest in the database; everything else lives in SQLite (or Postgres, your call) too.
        </LI>
        <LI>
          <Strong>BYO model.</Strong> Genosyn doesn&apos;t resell AI. You bring an Anthropic /
          OpenAI API key, a custom OpenAI-compatible endpoint, or eligible ChatGPT subscription
          access for OpenAI once, in Settings → AI Models, and attach it to as many employees as
          you like. API-key and custom models run in Genosyn&apos;s own harness, so there is no
          separate runtime to install. Claude subscription credentials
          are not supported; see{" "}
          <DocLink to="/docs/models">AI Models</DocLink>.
        </LI>
        <LI>
          <Strong>Fast feedback.</Strong> Everyday actions update the screen immediately while the
          server finishes in the background. Progress follows you between pages; if a request fails,
          Genosyn surfaces the error and restores the affected item or draft.
        </LI>
        <LI>
          <Strong>Room to work.</Strong> Operational pages expand to the full main pane, so tables,
          dashboards, and queues make useful use of large monitors while reading and writing
          surfaces retain focused line lengths.
        </LI>
        <LI>
          <Strong>Live by default.</Strong> Because your AI Employees work on their own schedule,
          the screens stay live: a routine finishing, an employee moving a todo or leaving a
          comment, an invoice going out, a base record being written — the list or page you&apos;re
          looking at refreshes itself over a single WebSocket, no reload required. It works the same
          across browser tabs.
        </LI>
      </UL>

      <H2 id="explore-the-website">Explore the website</H2>
      <P>
        The <DocLink to="/">Genosyn website</DocLink> opens with a sample company at work. Choose{" "}
        <Strong>Support</Strong>, <Strong>Finance</Strong>, or <Strong>Engineering</Strong> to
        follow an AI Employee from an incoming request through each work step to a finished result.
        Choosing an example, selecting a step, or using <Strong>Next step</Strong> pauses playback
        so you can read at your own pace. <Strong>Pause animation</Strong> freezes the current
        moment; <Strong>Play animation</Strong> resumes it. Product previews also have selectable
        steps and playback controls. Automatic playback rests when a demo is off screen or its
        browser tab is hidden. Your device&apos;s reduced-motion preference stops automatic playback
        and page entrances throughout the website; every example remains available. The examples are
        illustrative and are not connected to your company&apos;s records.
      </P>

      <H2 id="where-to-start">Where to start</H2>
      <P>
        If you&apos;ve never run Genosyn before, the fastest path is{" "}
        <DocLink to="/docs/install">Install</DocLink> →{" "}
        <DocLink to="/docs/employees">create your first AI Employee</DocLink> →{" "}
        <DocLink to="/docs/routines">schedule a routine</DocLink>. That whole loop takes about ten
        minutes if Docker is already running.
      </P>
      <P>
        Once you&apos;re signed in, every session starts on <Strong>Home</Strong> — pending
        Decisions, unread mentions and DMs, todos assigned to you, reviews and Approvals waiting on
        you, your <DocLink to="/docs/email">Drafts and Starred email totals</DocLink>, the latest
        unread <DocLink to="/docs/tldrs">TLDR</DocLink> and, for owners and admins, the newest{" "}
        <DocLink to="/docs/board-letters#home">letter to the board</DocLink> they have not read, the{" "}
        <DocLink to="/docs/employees#work-timeline">AI Employee bubbles</DocLink> beside your
        greeting. The small bubbles sit in the header, leaving the cards below the full width of the
        page. Each bubble shows who is working now; choose one to open that employee&apos;s work
        timeline for the day, with times and a plain-English account of what they did. The details
        stay in the popup until you ask for them. When something needs you — or a fresh recap is
        ready — it&apos;s the first thing you see. On wider screens, the smaller queue cards share
        rows in pairs; an unpaired last card expands to fill its row. Summary counters also share
        the available width: a lone unread-notification counter fills the row, and the remaining
        counters expand as others clear. A queue shown on its own stays compact when it has only a
        few items.
      </P>
      <P>
        <Strong>A new company starts with a checklist.</Strong> Until it is set up, owners and
        admins see <Strong>Get your company running</Strong> at the top of Home: write the
        company&apos;s <DocLink to="/docs/goals">Goal</DocLink>, hire an AI Employee, connect its{" "}
        <DocLink to="/docs/models">AI Model</DocLink>, give it a{" "}
        <DocLink to="/docs/routines">Routine</DocLink>, and invite your team. Each step carries the
        button that does it and ticks itself off however you did it, and the next one is
        highlighted. The checklist leaves once every step is done. Hide it sooner with its{" "}
        <Strong>✕</Strong>; if the company still can&apos;t work — no Goal, or no AI Model — a
        one-line <Strong>Finish setting up</Strong> banner stays in its place.
      </P>
      <P>
        Home only shows you what it actually has. Every queue — failed{" "}
        <DocLink to="/docs/routines">routines</DocLink>, mentions,{" "}
        <DocLink to="/docs/tasks">todos</DocLink>, pending Decisions, reviews, unread messages,
        email, Approvals, system health — disappears when it&apos;s empty rather than sitting there
        reporting that nothing is waiting. Dismissing a TLDR removes it from your Home only; its
        history remains available, and colleagues keep seeing it until they dismiss it themselves.
        A letter to the board works the same way, and also leaves once you open it.
        Use <Strong>Mark all as read</Strong> on <Strong>Needs your attention</Strong> to clear your
        unread notifications together; they remain available in the bell&apos;s history, which the{" "}
        <Strong>Unread notifications</Strong> counter and <Strong>All notifications</Strong> open in
        place (<Code>Esc</Code> closes the bell). An Approval or a review there opens straight into
        its Approve and Reject, or <Strong>Approve &amp; mark done</Strong> and{" "}
        <Strong>Push back</Strong>; every notification opens in the company it came from. So the page
        is only ever as long as your day is busy, and on a quiet one it says{" "}
        <Strong>Nothing needs you right now</Strong> and leaves it at that. The{" "}
        <DocLink to="/docs/employees#work-timeline">AI Employee bubbles</DocLink> stay available in
        the header, because a quiet day for you can still be a busy one for your AI Employees.
      </P>
      <P>
        <Strong>Active decisions</Strong> appears near the top of Home with up to three pending
        items and the total waiting. Answer your AI Employees there; owners and admins can also
        review proposed work and email replies. Select <Strong>All decisions</Strong> to open the{" "}
        <DocLink to="/docs/decisions">Decision stack</DocLink>; its{" "}
        <DocLink to="/docs/decisions#active-and-history">History</DocLink> page keeps everything
        already settled.
      </P>
      <P>
        <Strong>Clicking a row on Home keeps you on Home.</Strong> A pending Decision can be
        answered or dismissed directly in its preview. An unread channel opens the messages
        themselves, scrolled to the line where your unread run starts, with the full Workspace
        composer under it — <Code>@</Code> an AI Employee and watch it start typing right there (see{" "}
        <DocLink to="/docs/workspace-chat">Workspace chat</DocLink>); a todo opens its description,
        pickers and comments; an approval opens what the AI Employee actually asked for, with
        Approve and Reject on it; a failing health check opens the rows behind the number; a failed{" "}
        <DocLink to="/docs/routines">routine</DocLink> opens its log. Each one carries a button to
        the full page — <Strong>Open in Workspace</Strong>, <Strong>Open the board</Strong>,{" "}
        <Strong>Approvals inbox</Strong> — for when you want the context around the thing rather
        than the thing. ⌘-click (Ctrl-click on Windows and Linux) or middle-click a row to skip the
        peek and go straight to the full page, as you always could.
      </P>
      <P>
        <Strong>The sidebar is the map.</Strong> Every section you can open is listed down the left
        of every page, grouped by what it is for: <Strong>Home</Strong>, the{" "}
        <DocLink to="/docs/decisions">Decision stack</DocLink>, <Strong>Goals</Strong> and{" "}
        <Strong>What happened</Strong> at the top, then <Strong>Work</Strong>,{" "}
        <Strong>AI team</Strong>, <Strong>Knowledge</Strong>, <Strong>Engineering</Strong> and{" "}
        <Strong>Business</Strong>, with <Strong>Settings</Strong> and <Strong>Help</Strong> at the
        bottom. The number beside the Decision stack counts everything waiting on you — questions,
        reviews and Approvals — whichever page you are on. Click a group&apos;s name to open or
        close it; Knowledge, Engineering and Business start closed and open by themselves when you
        go to one of their sections. <Strong>Collapse</Strong>, at the bottom, turns the sidebar
        into a column of icons, which is how it starts in a window narrower than 1280 pixels; hover
        an icon for its name. This browser remembers both choices. Your company&apos;s name at the
        top of the sidebar switches companies or creates a new one. On a phone, the menu button at
        the top left opens the sidebar, and the section&apos;s name beside it opens that
        section&apos;s own pages.
      </P>
      <P>
        <Strong>Search or jump to</Strong>, at the top of every page, is the quickest way
        anywhere: click it or press <Code>⌘K</Code> (<Code>Ctrl K</Code> on Windows and Linux),
        type a few letters, press <Code>↵</Code>. It answers to the words you already know, so
        &ldquo;cron&rdquo; finds <DocLink to="/docs/routines">Routines</DocLink> and
        &ldquo;slack&rdquo; finds Workspace. With nothing typed it lists every section in the
        sidebar&apos;s groups, and the <Code>G</Code> shortcuts reach every section too. Your
        avatar, at the top right, holds your account, the theme, the keyboard shortcuts and{" "}
        <Strong>Log out</Strong>.
      </P>
      <P>
        The palette finds the pages inside each section as well. Type &ldquo;recurring&rdquo; and{" "}
        <DocLink to="/docs/finance">Finance</DocLink>&apos;s <Strong>Recurring invoices</Strong>{" "}
        appears under <Strong>Pages</Strong>, beside Routines; &ldquo;members&rdquo; opens Settings →
        Members, &ldquo;drafts&rdquo; opens your Email drafts, and &ldquo;new invoice&rdquo; starts
        a new invoice. Each page shows the section it belongs to, and whichever group holds the
        closest match comes first, so <Code>↵</Code> opens it when no AI Employee matches (see
        below). Add the section&apos;s name to narrow
        things down: &ldquo;revenue accounts&rdquo; finds Revenue&apos;s Accounts and not
        Finance&apos;s Chart of accounts. Pages only appear when you can open them, here and in each
        section&apos;s sidebar alike: a Member doesn&apos;t see admin-only pages such as Usage,
        Single sign-on, or the Audit log, and Finance pages follow the finance access an owner or
        admin set for you on Settings → Members. A bookmark or a shared link can still lead a Member
        to Usage, Single sign-on, the Audit log, or the Email logs; each then says that only owners
        and admins can open it, rather than failing to load.
      </P>
      <P>
        A product&apos;s name works too. Type <Code>starter plan</Code> and Finance&apos;s{" "}
        <Strong>Products &amp; services</Strong> opens filtered to it, price and description in
        view. A word that names a kind of thing — <Code>dashboard</Code>, <Code>chart</Code>,{" "}
        <Code>note</Code>, <Code>repo</Code> — says where to look, and the rest says which one:{" "}
        <Code>revenue dashboard</Code> leads with the Explore Dashboard called Revenue, with the
        Revenue section listed below it.
      </P>
      <P>
        <Strong>Each sidebar leads with what you come for.</Strong> Pages you open now and then sit
        under <Strong>Advanced</Strong> at the bottom of their section&apos;s sidebar, closed until
        you open it: Settings keeps <Strong>Tags</Strong>, <Strong>Single sign-on</Strong>,{" "}
        <Strong>Audit log</Strong> and <Strong>System Health</Strong> there, and Revenue keeps{" "}
        <Strong>Activities</Strong>, <Strong>Suppressions</Strong>, <Strong>Imports</Strong>,{" "}
        <Strong>Data quality</Strong>, <Strong>AI access</Strong> and <Strong>Setup</Strong>.
        Hovering it names what is inside, it opens by itself whenever you are on one of those
        pages, and the palette finds each of them as before. Settings groups the rest under{" "}
        <Strong>Company</Strong>, <Strong>Connections</Strong> and <Strong>Developers</Strong>;{" "}
        <Strong>Notification email</Strong>, under Connections, is how Genosyn emails people on the
        company&apos;s behalf, not your inbox, which is the{" "}
        <DocLink to="/docs/email">Email</DocLink> section.
      </P>
      <P>
        <Strong>Each column can be the width you want.</Strong> Drag the right edge of a sidebar,
        including the conversation lists in Chat, Workspace and Help, to make it wider or narrower.
        Panels that dock beside a page drag from their left edge: a{" "}
        <DocLink to="/docs/tasks">todo</DocLink>, <DocLink to="/docs/ask-ai">Ask AI</DocLink>, and
        the live browser and repository work in chat. Press <Code>Tab</Code> to reach an edge and the
        arrow keys move it, further with <Code>Shift</Code>. A column stops before the page beside it
        becomes too narrow to read, gives way when the window gets smaller, and comes back when there
        is room. This browser remembers each width.
      </P>
      <P>
        For pages you use every day, press <Code>G</Code> and then the page&apos;s letter:{" "}
        <Code>G H</Code> opens Home, <Code>G E</Code> opens AI Employees, and <Code>G R</Code> opens
        Routines. A few pages use a symbol instead; master admins open Admin with <Code>G =</Code>.
        Pressing <Code>G</Code>
        shows the complete destination map, so you never have to guess. Press <Code>?</Code>{" "}
        anywhere outside an editor to open the full shortcut guide. Genosyn pauses single-key
        shortcuts while you type, and ordinary <Code>Tab</Code> navigation has clear,
        context-appropriate focus styling plus a skip-to-main link.
      </P>
      <P>
        When a task comes to mind, press <Code>⌥T</Code> (<Code>Alt T</Code> on Windows and Linux)
        to <DocLink to="/docs/tasks#create-anywhere">create it</DocLink> on the spot, even
        mid-sentence, and carry on where you were.
      </P>
      <P>
        Dropdown fields are searchable throughout Genosyn. Open one and start typing to narrow its
        choices; use the arrow keys and <Code>↵</Code> to select. Lists populated from live company
        data update their search results as new choices load, and grouped or multi-select fields use
        the same search interaction.
      </P>
      <P>
        The palette searches your company&apos;s content too, not just sections and pages. Type two or
        more characters and matching <Strong>AI Employees</Strong> come first, above sections and
        pages, so typing an employee&apos;s name and pressing <Code>↵</Code> opens them. They can land a
        moment after the rest; if you have already moved down the list, the row you chose stays
        highlighted. Matching skills, routines, notebooks, notes, bases, channels, projects, todos,
        customers, charts, dashboards, repositories, and pipelines appear grouped beneath sections and
        pages, with <Strong>Product areas</Strong> such as Estimates or Workspace alongside. It
        matches <em>names</em> — plus a few fields you&apos;d
        naturally reach for, like a customer&apos;s email, a channel&apos;s topic, or an
        employee&apos;s role — never document bodies. Press <Code>↵</Code> to open a result; a todo
        takes you to its project&apos;s board, ticket number in hand. Results respect what you can
        see: restricted projects and private channels you aren&apos;t in stay out of the list, and
        customers follow your finance access. Without it, the same accounts appear as{" "}
        <Strong>Revenue accounts</Strong> that open in Revenue, with no billing email (see{" "}
        <DocLink to="/docs/customers#access">who can see customers</DocLink>). Product areas follow
        your finance access the way pages do: Finance, its pages such as Estimates and Invoices, and
        Customers appear only with Read-only or Full access. The Finance and Customers sections
        themselves stay listed; without access, each opens to a note explaining why.
      </P>

      <Callout kind="tip" title="Open source, permissively licensed.">
        Genosyn ships under Apache 2.0. The source lives at{" "}
        <ExtLink href={GITHUB_URL}>github.com/genosyn/genosyn</ExtLink>. File issues, send PRs, fork
        it — that&apos;s what it&apos;s there for.
      </Callout>

      <div className="mt-12 flex flex-wrap items-center gap-3">
        <Link
          href={INSTALL_DOCS_PATH}
          className="inline-flex items-center gap-2 rounded-full bg-ink px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-ink-800"
        >
          Install Genosyn
          <ArrowRight className="h-4 w-4" />
        </Link>
        <Link
          href="/docs/getting-started"
          className="inline-flex items-center gap-2 rounded-full border border-line-strong px-5 py-2.5 text-sm font-semibold text-ink transition hover:bg-paper-raised"
        >
          Onboard your first AI Employee
          <ArrowRight className="h-4 w-4" />
        </Link>
      </div>
    </>
  );
}

function Primitive({ icon, tag, body }: { icon: React.ReactNode; tag: string; body: string }) {
  return (
    <div className="rounded-2xl border border-line bg-paper-raised p-4">
      <div className="flex items-center gap-2">
        <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-paper text-ink-600 ring-1 ring-ink/[0.08]">
          {icon}
        </span>
        <span className="text-[11px] font-semibold uppercase text-ink-500">{tag}</span>
      </div>
      <p className="mt-3 text-[13.5px] leading-[1.6] text-ink-600">{body}</p>
    </div>
  );
}
