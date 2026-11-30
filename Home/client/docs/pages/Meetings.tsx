import {
  Callout,
  Code,
  DocLink,
  ExtLink,
  H2,
  H3,
  LI,
  OL,
  P,
  PageHeader,
  Strong,
  UL,
} from "@/docs/Prose";

export function Meetings() {
  return (
    <>
      <PageHeader
        eyebrow="Operations"
        title="Meetings"
        lead={
          <>
            Connect a Google calendar and Genosyn mirrors your agenda, so you can see what is coming
            up and your <DocLink to="/docs/employees">AI Employees</DocLink> can too. For Google
            Meet, a disclosed notetaker can join and record the call; for any meeting, you can
            upload audio or paste a transcript. Every meeting links to its{" "}
            <DocLink to="/docs/customers">Customer</DocLink>, created if you don&apos;t have one
            yet. Attendees who are already <DocLink to="/docs/revenue">Contacts</DocLink> get the
            call on their timeline, and the assigned employee writes up what was decided and files
            the follow-ups it promised.
          </>
        }
      />

      <H2 id="what">What this is</H2>
      <P>
        The <Strong>Meetings</Strong> section has two halves. The first is a read-only mirror of
        your calendar: Genosyn syncs events from a Google calendar into its own store so the agenda
        loads instantly and an AI Employee can answer &quot;what is on this afternoon&quot; without
        an API round trip. Your calendar stays the source of truth — every change Genosyn makes goes
        back through Google.
      </P>
      <P>
        The second half is what happens after a call. A meeting with a transcript gets read by the
        AI Employee that owns it, which produces a summary and a list of what people actually
        committed to. Those commitments become real dated rows in the{" "}
        <DocLink to="/docs/revenue">Follow-ups</DocLink> queue your team already works from — not a
        second inbox nobody opens. <Strong>Meetings → Recorded</Strong> lists every meeting,
        newest first, 50 at a time: <Strong>Load older meetings</Strong> at the foot of the list
        reads the next 50, and the line beside it says how many there are in all.
      </P>

      <Callout kind="info" title="Live notetaking supports Google Meet.">
        Genosyn can join a Google Meet as a guest whose name discloses that it is a recording
        notetaker. It does not join Zoom, Microsoft Teams, or Webex. Uploading a recording or
        pasting a transcript remains the fallback for every meeting platform, and all three paths
        use the same transcription, linking, write-up, and follow-up flow.
      </Callout>

      <H2 id="connect">Connecting a calendar</H2>
      <P>
        Meetings rides on the existing <DocLink to="/docs/integrations">Google integration</DocLink>
        , so a calendar is one Google connection that granted the Calendar product at consent time.
        Connecting, disconnecting and configuring a calendar are owner and admin actions; any member
        can sync one and work with the meetings it produces.
      </P>
      <OL>
        <LI>
          Open <Strong>Settings → Integrations</Strong> and add (or reconnect) a{" "}
          <Strong>Google</Strong> connection. On Google&apos;s consent screen, tick the{" "}
          <Strong>Calendar</Strong> product so the connection carries the Calendar scope.
        </LI>
        <LI>
          Open <Strong>Meetings → Calendars</Strong> and press <Strong>Connect calendar</Strong>.
          Pick the connection, then the calendar you want mirrored — your primary one, or any shared
          calendar the account can read.
        </LI>
        <LI>
          The agenda fills in within a few minutes. After the first pass, sync is incremental:
          Google hands back only what changed, so a pass costs almost nothing and runs every five
          minutes.
        </LI>
      </OL>
      <P>
        Genosyn mirrors a moving window around today (60 days either side by default) and lets
        anything outside it fall away. The mirror is a cache — a recorded meeting keeps its
        transcript long after the invite ages out.
      </P>
      <P>
        A connected calendar is also where meetings booked from an email go. In a conversation,{" "}
        <DocLink to="/docs/email#schedule-meeting">Schedule</DocLink> reads the thread for the
        agreed time and zone, creates the event with a Google Meet link, and has Google send the
        invitations — the event then shows up in this agenda like any other.
      </P>

      <H2 id="agenda">The agenda</H2>
      <P>
        <Strong>Meetings → Agenda</Strong> lists the next seven days across every connected
        calendar, grouped by day. Each row shows the start time and length, the call (Google Meet,
        Zoom, Teams), how many people are invited and how they answered — accepted, maybe, awaiting
        reply, declined — and whether a notetaker is set to join. A call in progress is marked{" "}
        <Strong>Now</Strong>, and one starting within the hour says how soon. Use the arrows to move
        a week at a time and <Strong>Today</Strong> to come back, and the search box to find an
        event by its title, its place, or anyone on the invite.
      </P>
      <P>Press a row to open it in place. You see:</P>
      <UL>
        <LI>
          <Strong>Everyone on the invite</Strong> — name, email address, and their reply. The
          organizer and optional guests are labelled. An attendee who is already a{" "}
          <DocLink to="/docs/revenue">Contact</DocLink> has their name linked to their Contact page.
          On a larger meeting, the replies above the list filter it, so &quot;who declined&quot; is
          one press.
        </LI>
        <LI>
          <Strong>The details</Strong> — when, who organized it, where, the call, and the
          invite&apos;s own notes.
        </LI>
        <LI>
          <Strong>Where to go next</Strong> — <Strong>Open meeting</Strong> (its notes, recording
          and transcript, once Genosyn keeps a meeting for the event), <Strong>Join call</Strong>,
          and <Strong>Open in Google Calendar</Strong>.
        </LI>
      </UL>
      <P>
        The open event is part of the page address, so you can share a link straight to it, and a
        meeting&apos;s own page links back to its event with <Strong>On the agenda</Strong>.
      </P>

      <H3 id="email-attendees">Emailing attendees</H3>
      <P>
        <Strong>Email attendees</Strong> opens a new message to everyone on the invite without
        leaving the agenda. The arrow beside it writes only to{" "}
        <Strong>who accepted or said maybe</Strong>, or only to{" "}
        <Strong>who hasn&apos;t replied</Strong>. The envelope on each attendee writes to just them,
        and the envelope on a row writes to everyone without opening it. The copy button puts every
        address on your clipboard instead.
      </P>
      <P>
        The message starts with the meeting&apos;s title as its subject, and its date, time and join
        link under the space where you write. Your own calendar address is left out. It is the same{" "}
        <DocLink to="/docs/email">New message</DocLink> window as in Email: add or remove
        recipients, Cc and Bcc, and attach files with <Strong>Attach</Strong>, by dropping them in,
        or by pasting. It sends from the mailbox you last used in Email; with more than one
        connected, a <Strong>From</Strong> picker lets you choose. Once it has gone, the agenda says
        so with a link to the conversation in Email, where replies arrive.
      </P>
      <P>
        With no mailbox connected, the window offers <Strong>Connect a mailbox</Strong>, or{" "}
        <Strong>Use my mail app</Strong> to hand the same recipients, subject and message to your
        computer&apos;s mail app. A meeting&apos;s page has the same <Strong>Email</Strong> button
        above its attendees.
      </P>

      <H2 id="recording">Capturing a meeting</H2>
      <P>
        Open any meeting from <Strong>Meetings → Recorded</Strong>, or press{" "}
        <Strong>New meeting</Strong> on the agenda for a call that was never on a calendar — that
        form takes a Google Meet link and a notetaker, so an ad-hoc call can be joined and recorded
        exactly like a calendar one. Then either:
      </P>
      <UL>
        <LI>
          <Strong>Start notetaker</Strong> — available on a scheduled Google Meet, or after a join
          attempt failed or was skipped before it saved a recording. Genosyn joins as a disclosed
          guest and waits for somebody in the call to admit it. The meeting page shows the joining
          and recording state while it works. Press <Strong>Stop notetaker</Strong> to make it
          leave; audio already captured is saved and processed.
        </LI>
        <LI>
          <Strong>Upload a recording</Strong> — mp3, m4a, wav, webm, ogg, flac, mp4, or mov, up to
          25 MB by default; a master admin can raise or lower that cap at{" "}
          <Code>Admin → Runtime</Code>. Genosyn transcribes it, then writes it up.
        </LI>
        <LI>
          <Strong>Paste a transcript</Strong> — whatever Zoom, Meet, or Teams already produced.
          Lines shaped <Code>Speaker: words</Code> keep their speaker. This path needs no
          transcription backend at all, so it works on every install.
        </LI>
      </UL>

      <H3 id="transcription">Where transcription runs</H3>
      <P>
        A Google Meet the notetaker joined is transcribed by Meet itself. The notetaker turns on
        Meet&apos;s live captions, which only it sees, and keeps every line under the name of the
        person who said it. That transcript needs no speech-to-text model, so a call reaches the
        customer&apos;s timeline even when none of your AI Models can transcribe. Meet captions in
        its caption language, English by default; for a call held in another language, set
        Meet&apos;s caption language to match during the call.
      </P>
      <P>
        Uploaded recordings, and joined calls where no captions appeared, are transcribed instead.
        That transcription has <Strong>no credential of its own</Strong>. It borrows the assigned AI
        Employee&apos;s own <DocLink to="/docs/models">AI Model</DocLink>:
      </P>
      <UL>
        <LI>
          An <Strong>OpenAI</Strong> model sends the audio to OpenAI&apos;s audio endpoint using a
          key already on that model — the next of its{" "}
          <DocLink to="/docs/models#api-keys">API keys</DocLink> in turn, skipping one that is
          resting after a refusal.
        </LI>
        <LI>
          A <Strong>custom endpoint</Strong> sends it to whatever OpenAI-compatible server the model
          points at. Point it at a local whisper.cpp or faster-whisper and the audio never leaves
          your network. A server that only serves a chat model (vLLM or Ollama running one LLM) has
          no speech-to-text route, and the meeting reports <Code>Transcription failed (404)</Code>;
          give the notetaker a model whose endpoint transcribes.
        </LI>
        <LI>
          <Strong>Anthropic</Strong> models publish no speech-to-text endpoint, and say so plainly
          rather than failing obscurely. Give the employee an OpenAI or custom model for
          transcription, or paste transcripts instead.
        </LI>
      </UL>

      <H2 id="auto">Recording automatically</H2>
      <P>
        Each calendar has an <Strong>auto-record</Strong> setting on{" "}
        <Strong>Meetings → Calendars</Strong>, which only owners and admins can change. It is{" "}
        <Strong>off</Strong> by default and stays off until you change it, because the people on the
        other end of a call did not agree to anything. Auto-record applies only to events with a
        Google Meet link; Zoom, Microsoft Teams, Webex, and other conference links remain on the
        agenda but are not joined.
      </P>
      <UL>
        <LI>
          <Strong>Never</Strong> — nothing is recorded without you asking. The default.
        </LI>
        <LI>
          <Strong>Google Meets with outside attendees</Strong> — only calls where somebody is not on
          one of your own email domains. The sales-call case.
        </LI>
        <LI>
          <Strong>Every Google Meet</Strong> — internal ones too.
        </LI>
      </UL>
      <P>
        A calendar also has to name a <Strong>notetaker</Strong> — the AI Employee that records the
        call and writes it up. Naming one gives that employee a <Strong>Record</Strong> Grant for
        this calendar, which is the authority the notetaker actually joins under; it appears under{" "}
        <Strong>Meetings → AI access</Strong>, where you can review or revoke it like any other
        Grant. Without a notetaker nothing is recorded automatically, because a recording nobody
        reads is not worth taking.
      </P>
      <P>
        Shortly before a qualifying meeting starts, Genosyn opens its Google Meet link under the
        selected employee&apos;s name followed by <Code>(AI notetaker — recording)</Code>. It
        dismisses Google&apos;s pre-join prompts, keeps its microphone and camera off, types its
        name and asks to join the way a person would (Google checks that a guest is not a bot before
        it passes the request to the host), and waits to be admitted for as long as the call is
        scheduled to run (up to 30 minutes), asking again if Google times its first request out — so
        a host who joins late still gets a notetaker. Then it captures the call audio inside the App
        container, turns on Meet&apos;s live captions in its own view of the call, and stores the
        recording with those captions as the meeting&apos;s transcript when the call ends (see{" "}
        <DocLink to="/docs/meetings#transcription">Where transcription runs</DocLink>). The
        notetaker does not turn on a camera or present itself as a human attendee.
      </P>
      <P>
        If a join fails while the call is still running — the lobby was not ready, nobody had
        started the meeting yet — Genosyn tries again a couple of times over the first few minutes
        rather than writing the meeting off. A meeting it decided <em>not</em> to record says so on
        the meeting page, and <Strong>Start notetaker</Strong> is still there if you disagree and
        the call is still live.
      </P>
      <Callout kind="info" title="The standard Docker install includes meeting presence.">
        The App image includes Chrome, PulseAudio, and ffmpeg, so the normal Docker installation
        needs no separate recorder service. A source installation must provide a
        Playwright-compatible Chrome or Chromium, a running PulseAudio server with{" "}
        <Code>pactl</Code>, and ffmpeg built with PulseAudio and libopus support. If any of them is
        unavailable, use the upload or paste path while you correct the host setup.
      </Callout>
      <Callout kind="warn" title="A guest cannot bypass the meeting host.">
        The notetaker is not signed into your Google account. A host or participant must admit it
        from the waiting room, and a Google Workspace policy that blocks guests or requires an
        authenticated account can prevent it from joining. Genosyn cannot bypass admission,
        sign-in-only meetings, or other interactive Google checks; the meeting page keeps the
        failure reason so you can retry or supply the recording or transcript yourself.
      </Callout>
      <H3 id="notetaker-lobby">No notetaker in the Google Meet lobby</H3>
      <P>
        <Strong>Joining</Strong> includes opening Meet and preparing the guest request. It does not
        yet confirm that the notetaker is waiting in the host&apos;s lobby. Genosyn handles
        Meet&apos;s prompts to continue without a microphone or camera, then checks whether Meet
        actually accepted the join request.
      </P>
      <P>
        If joining fails, the meeting page says which step it stopped at: Meet never offered an Ask
        to join button, the request was sent but Meet did not confirm it reached the host, or a
        confirmed lobby wait expired without admission. The failed attempt closes its browser, so
        there is no notetaker left to admit. Correct the reported problem, then press
        <Strong> Start notetaker</Strong> again while the host is in the call.
      </P>
      <P>
        <Strong>Google Meet blocked the guest notetaker</Strong> means Google answered{" "}
        <em>You can&apos;t join this video call</em> before the host saw a request. Google refuses
        signed-out guests it does not trust, even on calls that let anyone ask to join, so the
        meeting&apos;s access settings are not the cause. Genosyn tries again during the first
        minutes of the call; keep <Strong>Humanize input</Strong> on at{" "}
        <Code>Admin → Runtime → Browser</Code>, because Meet refuses a guest whose name and click
        arrive without a person&apos;s typing and pointer movement.
      </P>
      <P>
        Check that the meeting link matches the call, and ask the host to review Google Meet&apos;s
        <Strong> Host controls → Meeting access</Strong>. For Trusted access, enable
        <Strong> Anyone with the meeting link can ask to join</Strong>; Restricted access has an
        equivalent option for anyone to ask. If asking is disabled, Google can reject anonymous
        notetakers without showing a lobby request. See{" "}
        <ExtLink href="https://support.google.com/a/users/answer/11989526?hl=en">
          Google&apos;s meeting access guide
        </ExtLink>
        . Meetings that require a signed-in account still need the upload or paste fallback.
      </P>
      <Callout kind="warn" title="Recording other people has rules where you live.">
        Many jurisdictions require every participant&apos;s consent before a call is recorded. The
        guest name discloses that Genosyn records, but that is not a substitute for announcing the
        recording and obtaining whatever consent your policy and local law require.
      </Callout>

      <H2 id="customer">The meeting&apos;s customer</H2>
      <P>
        As soon as a meeting has someone from outside the company on it, Genosyn links it to one{" "}
        <DocLink to="/docs/customers">Customer</DocLink>, whether you created the meeting, added
        attendees later, or the notetaker armed it from a calendar. The meeting&apos;s page names
        the customer in its header and on a <Strong>Customer</Strong> card, and the customer&apos;s{" "}
        <Strong>Meetings</Strong> tab lists the meeting, so you can go either way.
      </P>
      <P>
        It picks the account most of the outside attendees belong to, by looking for each of them:
      </P>
      <UL>
        <LI>a Contact linked to an account;</LI>
        <LI>an account, or one of its billing contacts, with that exact address;</LI>
        <LI>an account on their email domain, subdomains included.</LI>
      </UL>
      <P>
        If nobody is known, Genosyn <Strong>creates one Customer</Strong>, for the company with the
        most people on the call. It starts as a <Strong>Prospect</Strong>, so it means nothing to
        Finance until you invoice it. <Code>sam@acme-corp.com</Code> creates{" "}
        <Strong>Acme Corp</Strong> on <Code>acme-corp.com</Code>; a free-mail address like{" "}
        <Code>priya@gmail.com</Code> creates an account for that one person, named by their address,
        because Gmail is nobody&apos;s company. Rename it whenever you like.
      </P>
      <P>
        Your own company never becomes a customer: colleagues on your domains are left out, along
        with the exact addresses of your Members, calendars, and mailboxes. So are no-reply senders,
        Google&apos;s calendar addresses, and well-known notetaker bots. A meeting of only those
        people stays unlinked.
      </P>
      <Callout kind="info" title="Not a customer? Archive it.">
        Archiving an account is how you tell Genosyn a company isn&apos;t a customer. Later meetings
        with them link to the archived account instead of creating a new one.
      </Callout>
      <P>
        To set it yourself, press <Strong>Change</Strong> or <Strong>Link</Strong> on the card, and
        choose a customer or <Strong>Remove link</Strong>. Your choice is final: Genosyn stops
        working that meeting&apos;s customer out from its attendees, so a removed link stays
        removed. Merging two customers takes their meetings along.
      </P>
      <P>
        Meetings made before this existed keep what they had until someone adds an attendee, presses{" "}
        <Strong>Re-link</Strong>, or links them on the card. Customers follow{" "}
        <DocLink to="/docs/customers#access">Finance access</DocLink>: a Member with none still sees
        the whole meeting and that it has a customer, but not which one.
      </P>

      <H2 id="linking">How a call reaches the customer</H2>
      <P>
        When a transcript lands, Genosyn matches attendee addresses against your existing Contacts
        and writes the call onto the matching Contact, Deal, and account timelines as a{" "}
        <Strong>meeting</Strong> activity, with an <Strong>Open meeting</Strong> link back to it.
        When no Contact&apos;s row reaches the meeting&apos;s customer, the customer gets a row of
        its own.
      </P>
      <P>
        It <Strong>links to Contacts that already exist and never creates one</Strong>. This is the
        same rule mail sync follows, for the same reason: a calendar is mostly colleagues, vendors,
        recruiters, and one-off strangers, and a Contact per attendee would bury the list of people
        you actually sell to. Adding a Contact stays something a human, an import, or a signal does.
      </P>
      <P>
        Linking is safe to re-run, and the meeting page has a <Strong>Re-link</Strong> button for
        exactly that: create the Contact, press it, and the call appears on their timeline. Nothing
        is ever written twice.
      </P>

      <H2 id="followups">The write-up and the follow-ups</H2>
      <P>
        The notetaker employee reads the transcript and returns two things: a short summary of what
        was decided, and the list of things somebody committed to. Each commitment is filed through
        the same path a human uses, so it lands in <Strong>Revenue → Follow-ups</Strong> with a due
        date, an owner, and a link to the Deal and account the call belonged to.
      </P>
      <P>
        The employee is asked for commitments, not topics — and an empty list is a correct answer. A
        call where nothing was promised produces no follow-ups.
      </P>
      <P>
        Filing follow-ups is a Revenue write, so the employee needs <Code>write</Code> revenue
        access. Without it you still get the summary and the action items on the meeting page; they
        just do not enter the queue.
      </P>

      <H2 id="ai">Giving an AI Employee access</H2>
      <P>
        Owners and admins grant Meetings access per calendar under{" "}
        <Strong>Meetings → AI access</Strong>. Members are not listed there: a human with company
        access already sees every meeting, and this table governs only what the AI surface can
        reach.
      </P>
      <UL>
        <LI>
          <Strong>Read</Strong> — see the agenda, the meetings, and their transcripts.
        </LI>
        <LI>
          <Strong>Record</Strong> — read, plus start the notetaker on a Google Meet. It does not add
          live-join support for other conference platforms.
        </LI>
      </UL>
      <P>
        Naming an employee as a calendar&apos;s notetaker under{" "}
        <Strong>Meetings → Calendars</Strong> gives it <Strong>Record</Strong> on that calendar, so
        the two controls cannot disagree. The Grant shows up in this table and can be revoked here;
        revoking it stops the notetaker joining that calendar&apos;s calls, and the meeting page
        says so.
      </P>
      <P>The tools an employee gets, once granted:</P>
      <UL>
        <LI>
          <Code>list_meetings</Code> — recorded and upcoming calls, filterable by account, Contact
          or date, which is how it answers &quot;when did we last speak to them&quot;. It pages
          through every meeting on the calendars the employee holds a Grant to, and says how many
          more match on calendars it does not.
        </LI>
        <LI>
          <Code>get_meeting</Code> — attendees, the summary, and the action items already filed.
        </LI>
        <LI>
          <Code>get_meeting_transcript</Code> — what was actually said, for when the summary is not
          enough.
        </LI>
        <LI>
          <Code>start_notetaker</Code> — ask the disclosed guest to join an upcoming Google Meet.
          Recording and transcription continue in the background, and the same Record Grant is
          required.
        </LI>
      </UL>
      <P>
        Separately, a Google connection with the Calendar scope gives an employee the{" "}
        <Code>calendar_*</Code> tools — listing, creating, moving, and cancelling events on the
        calendar itself. Those are governed by the connection&apos;s own{" "}
        <DocLink to="/docs/integrations">Grant</DocLink>, not by this table.
      </P>

      <H2 id="disconnect">Disconnecting a calendar</H2>
      <P>
        Removing a calendar deletes its mirrored events, meetings, and transcripts. The Google
        connection itself is left alone — Gmail or Drive may still be using it — and timeline
        entries already written stay put, because they are evidence that the call happened and that
        remains true afterwards.
      </P>
    </>
  );
}
