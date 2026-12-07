import { useEffect, useState } from "react";
import { authClient, type AuthStatus, type User } from "../api/authClient";
import { AccountBar, SignIn } from "./SignIn";
import { MyProjectsCard } from "./MyProjectsCard";
import { KarnexLogo } from "./KarnexLogo";

interface Props {
  onCreateNew: () => void;
  onOpenExisting: () => void;
  onImportRequirements: () => void;
  onCreateRequirementsManually: () => void;
  /** opens one of the projects listed on the Start screen */
  onOpenProject?: (id: string) => void;
  /** back from a project: open on Start here (My projects), not on the introduction */
  startHere?: boolean;
}

// Shown before a project is open. Two screens: the home page (what the studio is
// and does), then "Start here" with the four ways to begin.

const DOES = [
  ["Reads your requirement documents", "Excel, Word, PDF and CSV. It finds the inputs, outputs and networks, and quotes the line each one came from."],
  ["Chooses the ECU board", "Checks every Open ECU variant against the I/O you need, or lets you decide after the signals are known. Your own boards come in by HSIS import."],
  ["Assigns a pin to every signal", "Each proposal shows its reason. A pin with another HSIS function is flagged before you accept it, and accepted deviations are recorded."],
  ["Shows each application", "A block diagram per application with its inputs and outputs, and one combined view of the signals they share."],
  ["Writes the configuration", "K-Stack module files with the driver values you set: ADC resolution, PWM frequency, debounce, timeouts."],
  ["Answers on every page", "An assistant that knows your project, S32 Design Studio and K-Stack, and follows the instructions you keep in the project file."],
] as const;

export function EmptyWorkspace({
  onCreateNew,
  onOpenExisting,
  onImportRequirements,
  onCreateRequirementsManually,
  onOpenProject,
  startHere,
}: Props) {
  const [screen, setScreen] = useState<"home" | "signin" | "start">(startHere ? "start" : "home");
  // sign-in: null until the server has answered; a server without sign-in answers enabled=false
  const [auth, setAuth] = useState<AuthStatus | null>(null);
  useEffect(() => {
    let alive = true;
    authClient.status().then((s) => { if (alive) setAuth(s); })
      .catch(() => { if (alive) setAuth({ enabled: false, setupNeeded: false, user: null }); });
    return () => { alive = false; };
  }, []);
  const user: User | null = auth?.user ?? null;
  const needsSignIn = !!auth?.enabled && !user;

  if (screen === "signin" && needsSignIn) {
    return (
      <SignIn setup={!!auth?.setupNeeded} signup={!!auth?.signupOpen} onBack={() => setScreen("home")}
        onDone={(u) => { setAuth({ enabled: true, setupNeeded: false, user: u }); setScreen("start"); }} />
    );
  }

  if (screen !== "home" && !needsSignIn) {
    const first = user?.name?.split(/\s+/)[0];
    return (
      <div className="home home--start" data-testid="empty-workspace">
        <section className="home__start" aria-labelledby="home-start">
          <div className="home__startbar">
            <div className="home__startbrand">
              <KarnexLogo className="home__logo--sm" />
              <button type="button" className="home__back" onClick={() => setScreen("home")}>‹ Home</button>
            </div>
            {user && <AccountBar user={user} onSignedOut={() => { setAuth({ enabled: true, setupNeeded: false, user: null }); setScreen("home"); }} />}
          </div>
          <h2 id="home-start" className="home__starth">Start here</h2>
          <p className="home__lead">{first ? `Welcome, ${first}. ` : ""}Create a project, continue one, or begin from your requirements.</p>

          <MyProjectsCard user={user} onOpen={onOpenProject} onCreateNew={onCreateNew} onOpenExisting={onOpenExisting} />

          <div className="start__cols start__cols--below">
            <div className="start__main">
              <section className="start__group" aria-labelledby="start-proj">
                <h3 id="start-proj" className="start__h"><span className="start__no">1</span> Project</h3>
                <div className="empty__grid">
                  <button className="action action--primary" onClick={onCreateNew}>
                    <span className="action__icon" aria-hidden>＋</span>
                    <span className="action__title">Create New Project</span>
                    <span className="action__desc">Name it, add the documents, pick the ECU and its pins.</span>
                  </button>
                  <button className="action" onClick={onOpenExisting}>
                    <span className="action__icon" aria-hidden>📂</span>
                    <span className="action__title">Open Existing Project</span>
                    <span className="action__desc">Continue previous work, or delete a project.</span>
                  </button>
                </div>
              </section>

              <section className="start__group" aria-labelledby="start-req">
                <h3 id="start-req" className="start__h"><span className="start__no">2</span> Requirements</h3>
                <div className="empty__grid">
                  <button className="action" onClick={onImportRequirements}>
                    <span className="action__icon" aria-hidden>⇪</span>
                    <span className="action__title">Import Requirements</span>
                    <span className="action__desc">Upload a requirements document.</span>
                  </button>
                  <button className="action" onClick={onCreateRequirementsManually}>
                    <span className="action__icon" aria-hidden>✎</span>
                    <span className="action__title">Create Requirements Manually</span>
                    <span className="action__desc">Author requirements by hand.</span>
                  </button>
                </div>
              </section>

            </div>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="home" data-testid="empty-workspace">
      <section className="home__hero">
        <div className="home__intro">
          <h1 className="home__h1"><KarnexLogo className="home__logo" /></h1>
          <h2 className="home__h2">Agentic ECU Product Development Platform</h2>
          <p className="home__lead">
            Give it the requirement documents. It reads them, picks the ECU board, assigns the pins,
            writes the configuration and prepares the build, showing its reason at each step so you
            verify instead of typing.
          </p>
          <div className="home__cta">
            <button className="btn btn--primary home__go" onClick={() => setScreen(needsSignIn ? "signin" : "start")}>Get started</button>
          </div>
        </div>
      </section>

      <section className="home__does" aria-labelledby="home-does">
        <h3 id="home-does" className="home__h3">What the studio does for you</h3>
        <dl className="home__list">
          {DOES.map(([title, text]) => (
            <div key={title} className="home__item">
              <dt>{title}</dt>
              <dd>{text}</dd>
            </div>
          ))}
        </dl>
      </section>

      <footer className="home__foot">
        <span>KARNEX Software Solutions</span>
        <span>www.karnex.in</span>
        <span>sales@karnex.in</span>
      </footer>
    </div>
  );
}
