import "./leaving"; // before everything that listens to the same
import { lazy, Suspense, useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router";
import { api } from "./api";
import { AttachedProvider } from "./attached/AttachedProvider";
import { BackupsProvider } from "./backups";
import { CommentsProvider } from "./comments/CommentsProvider";
import { BackupSettings } from "./screens/BackupStatus";
import { LastPiece } from "./screens/LastPiece";
import { Find } from "./screens/Find";
import { Mentions } from "./screens/Mentions";
import { NotFound } from "./screens/NotFound";
import { Outdated } from "./screens/Outdated";
import { Outline } from "./screens/Outline";
import { People } from "./screens/People";
import { AddPerson, PersonPage } from "./screens/Person";
import { Photos } from "./screens/Photos";
import { Problem } from "./screens/Problem";
import { RecoveryCode } from "./screens/RecoveryCode";
import { AddSource, SourcePage } from "./screens/Source";
import { SourceFilePage } from "./screens/SourceFile";
import { SourceFind } from "./screens/SourceFind";
import { Sources } from "./screens/Sources";
import { SignInWithCode } from "./screens/SignInWithCode";
import { PasskeySettings } from "./screens/PasskeySettings";
import { RecoverySettings, Settings, ViewingSettings } from "./screens/Settings";
import { Setup } from "./screens/Setup";
import { SignIn } from "./screens/SignIn";
import { SignInAgain, WordsOfSomeoneElse } from "./screens/SignInAgain";
import { WrongAddress } from "./screens/WrongAddress";
import { PhotosProvider } from "./photos/PhotosProvider";
import { codeOf, SessionProvider, useSession, type Me } from "./session";
import { SourcesProvider } from "./sources/SourcesProvider";
import { SharingProvider } from "./sharing/SharingProvider";
import { SubjectsProvider } from "./subjects/SubjectsProvider";
import { Layout } from "./ui/Layout";
import { NewerSite } from "./ui/NewerSite";
import { useOnce } from "./useOnce";
import { ViewingProvider } from "./viewing/viewing";
import { OutlineProvider } from "./writing/outline";
import { may } from "./writing/places";
import { typedAhead } from "./writing/typedAhead"; // from the first, as Write comes later
import { DesksProvider } from "./writing/useDesks";

// The editor is as large as all the rest, and nobody needs it to sign in.
const loadWrite = () => import("./screens/Write");
// After an update the server no longer has the file that this older page asks for.
const outdated = () => ({ default: Outdated });
const Write = lazy(() => loadWrite().then(({ Write }) => ({ default: Write }), outdated));
const Versions = lazy(() =>
  import("./screens/Versions").then(({ Versions }) => ({ default: Versions }), outdated),
);
const Export = lazy(() =>
  import("./screens/Export").then(({ Export }) => ({ default: Export }), outdated),
);
const ExportLook = lazy(() =>
  import("./screens/Export").then(({ ExportLook }) => ({ default: ExportLook }), outdated),
);
const Import = lazy(() =>
  import("./screens/Import").then(({ Import }) => ({ default: Import }), outdated),
);
const IndexMarks = lazy(() =>
  import("./screens/IndexMarks").then(({ IndexMarks }) => ({ default: IndexMarks }), outdated),
);
const Captions = lazy(() =>
  import("./screens/Captions").then(({ Captions }) => ({ default: Captions }), outdated),
);
const PhotoPage = lazy(() =>
  import("./screens/Photo").then(({ PhotoPage }) => ({ default: PhotoPage }), outdated),
);
const ToPhotos = lazy(() =>
  import("./transfer/ToPhotos").then(({ ToPhotos }) => ({ default: ToPhotos }), outdated),
);
const Zotero = lazy(() =>
  import("./screens/Zotero").then(({ Zotero }) => ({ default: Zotero }), outdated),
);
const Sharing = lazy(() =>
  import("./screens/Sharing").then(({ Sharing }) => ({ default: Sharing }), outdated),
);
const SharingPart = lazy(() =>
  import("./screens/Sharing").then(({ SharingPart }) => ({ default: SharingPart }), outdated),
);
const Comments = lazy(() =>
  import("./screens/Comments").then(({ Comments }) => ({ default: Comments }), outdated),
);
const Reading = lazy(() =>
  import("./reading/Reading").then(
    ({ Reading }) => ({ default: Reading }),
    () => ({ default: () => <Outdated forReaders /> }),
  ),
);

interface Site {
  public_origin: string;
}

/** Asks the server for its address, then shows the app. */
export function Start({ origin }: { origin: string }) {
  const [site, setSite] = useState<Site | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const load = async () => {
    try {
      setSite(await api.get<Site>("/site"));
    } catch (error) {
      setProblem(codeOf(error));
    }
  };
  useOnce(load);
  if (site !== null) return <App origin={origin} site={site} />;
  if (problem !== null) return <Problem code={problem} retry={load} />;
  return <Loading />;
}

export function App({ origin, site }: { origin: string; site: Site }) {
  // Passkeys belong to one address, and the server refuses changes sent from any other.
  if (origin !== site.public_origin) return <WrongAddress address={site.public_origin} />;
  return (
    <BrowserRouter>
      <SessionProvider>
        <Routes>
          {/* For anyone, so nobody is asked for, and the look is not that of who writes here. */}
          <Route
            path="/read/*"
            element={
              <ViewingProvider userKey="reader">
                <Suspense fallback={<Loading />}>
                  <Reading />
                </Suspense>
              </ViewingProvider>
            }
          />
          <Route
            path="*"
            element={
              <OwnViewing>
                <Routes>
                  {/* Outside Pages, so that nobody is asked for before the link is used. */}
                  <Route path="/setup" element={<Setup />} />
                  <Route path="*" element={<Pages />} />
                </Routes>
              </OwnViewing>
            }
          />
        </Routes>
      </SessionProvider>
    </BrowserRouter>
  );
}

function OwnViewing({ children }: { children: ReactNode }) {
  const { state } = useSession();
  const userKey = state.status === "in" ? state.me.user_key : undefined;
  return <ViewingProvider userKey={userKey}>{children}</ViewingProvider>;
}

function Pages() {
  const { state, load } = useSession();
  const isIn = state.status === "in";
  useEffect(() => {
    // Ahead of time, so that the first chapter opens as quickly as the next.
    if (isIn) loadWrite().catch(() => undefined);
  }, [isIn]);
  const user = state.status === "in" ? state.me.user_key : null;
  useLayoutEffect(() => {
    typedAhead.of(user);
  }, [user]);
  useOnce(() => {
    if (state.status === "unknown") void load();
  });
  switch (state.status) {
    case "unknown":
      return <Loading />;
    case "problem":
      return <Problem code={state.code} retry={load} />;
    case "out":
      // At any address, which then shows its own page after signing in.
      return (
        <Routes>
          <Route path="/recover" element={<SignInWithCode />} />
          <Route path="*" element={<SignIn expired={state.expired} />} />
        </Routes>
      );
    case "in":
      // Nobody goes on without a recovery code they have saved.
      if (state.me.needs_recovery_code || state.wantsNewCode)
        return <RecoveryCode wanted={!state.me.needs_recovery_code} />;
      if (state.visitor !== undefined)
        return (
          <BackupsProvider key={state.me.user_key}>
            <OutlineProvider>
              <DesksProvider>
                <WordsOfSomeoneElse visitor={state.visitor.me} isAtRisk={state.visitor.isAtRisk} />
              </DesksProvider>
            </OutlineProvider>
          </BackupsProvider>
        );
      return (
        // Nothing of one person is left for the next, who may sign in over an open page.
        <BackupsProvider key={state.me.user_key}>
          <OutlineProvider>
            <DesksProvider>
              <SourcesProvider>
                <SubjectsProvider>
                  <ForWriters role={state.me.role}>
                    <Routes>
                      <Route path="/" element={<LastPiece />} />
                      <Route path="/outline" element={<Outline />} />
                      <Route path="/write" element={<LastPiece />} />
                      <Route
                        path="/write/:pieceId"
                        element={
                          <Suspense fallback={<Loading />}>
                            <Write />
                          </Suspense>
                        }
                      />
                      <Route
                        path="/write/:pieceId/versions"
                        element={
                          <Suspense fallback={<Loading />}>
                            <Versions />
                          </Suspense>
                        }
                      />
                      {may(state.me.role, "work in a chapter") && (
                        <Route path="/find" element={<Find />} />
                      )}
                      <Route path="/sources" element={<Sources />} />
                      <Route path="/sources/new" element={<AddSource />} />
                      {may(state.me.role, "work in a chapter") && (
                        <Route
                          path="/sources/zotero"
                          element={
                            <Suspense fallback={<Loading />}>
                              <Zotero />
                            </Suspense>
                          }
                        />
                      )}
                      <Route path="/sources/:sourceId" element={<SourcePage />} />
                      {may(state.me.role, "work in a chapter") && (
                        <Route path="/sources/find" element={<SourceFind />} />
                      )}
                      {may(state.me.role, "work in a chapter") && (
                        <Route
                          path="/sources/:sourceId/files/:fileId"
                          element={<SourceFilePage />}
                        />
                      )}
                      {may(state.me.role, "work in a chapter") && (
                        <Route path="/people">
                          <Route index element={<People />} />
                          <Route path="new" element={<AddPerson />} />
                          <Route path="mentions" element={<Mentions />} />
                          {state.me.role === "admin" && (
                            <Route
                              path="index-marks"
                              element={
                                <Suspense fallback={<Loading />}>
                                  <IndexMarks />
                                </Suspense>
                              }
                            />
                          )}
                          <Route path=":subjectId" element={<PersonPage />} />
                        </Route>
                      )}
                      {may(state.me.role, "work in a chapter") && (
                        <Route path="/photos">
                          <Route index element={<Photos />} />
                          <Route
                            path="captions"
                            element={
                              <Suspense fallback={<Loading />}>
                                <Captions />
                              </Suspense>
                            }
                          />
                          {state.me.role === "admin" && (
                            <Route
                              path="from-word"
                              element={
                                <Suspense fallback={<Loading />}>
                                  <ToPhotos />
                                </Suspense>
                              }
                            />
                          )}
                          <Route
                            path=":photoId"
                            element={
                              <Suspense fallback={<Loading />}>
                                <PhotoPage />
                              </Suspense>
                            }
                          />
                        </Route>
                      )}
                      {may(state.me.role, "work in a chapter") && (
                        <Route
                          path="/export"
                          element={
                            <Suspense fallback={<Loading />}>
                              <Export />
                            </Suspense>
                          }
                        />
                      )}
                      {state.me.role === "admin" && (
                        <Route
                          path="/export/layout"
                          element={
                            <Suspense fallback={<Loading />}>
                              <ExportLook />
                            </Suspense>
                          }
                        />
                      )}
                      {state.me.role === "admin" && (
                        <Route
                          path="/import/*"
                          element={
                            <Suspense fallback={<Loading />}>
                              <Import />
                            </Suspense>
                          }
                        />
                      )}
                      {state.me.role === "admin" && (
                        <Route path="/sharing">
                          <Route
                            index
                            element={
                              <Suspense fallback={<Loading />}>
                                <Sharing />
                              </Suspense>
                            }
                          />
                          <Route
                            path="comments"
                            element={
                              <Suspense fallback={<Loading />}>
                                <Comments />
                              </Suspense>
                            }
                          />
                          <Route
                            path=":pieceId/:headingId?"
                            element={
                              <Suspense fallback={<Loading />}>
                                <SharingPart />
                              </Suspense>
                            }
                          />
                        </Route>
                      )}
                      <Route path="/recover" element={<Navigate to="/" replace />} />
                      <Route path="/settings" element={<Settings />}>
                        <Route index element={<ViewingSettings />} />
                        <Route path="passkeys" element={<PasskeySettings />} />
                        <Route path="recovery-code" element={<RecoverySettings />} />
                        {state.me.role === "admin" && (
                          <Route path="backups" element={<BackupSettings />} />
                        )}
                      </Route>
                      <Route path="*" element={<NotFound />} />
                    </Routes>
                  </ForWriters>
                </SubjectsProvider>
              </SourcesProvider>
              <SignInAgain />
              <NewerSite />
            </DesksProvider>
          </OutlineProvider>
        </BackupsProvider>
      );
  }
}

/**
 * The files of sources and the photos. No reviewer is told that there are any. And only an admin
 * shares parts of the book.
 */
function ForWriters({ role, children }: { role: Me["role"]; children: ReactNode }) {
  if (!may(role, "work in a chapter")) return children;
  return (
    <AttachedProvider>
      <PhotosProvider>
        {role === "admin" ? (
          <SharingProvider>
            <CommentsProvider>{children}</CommentsProvider>
          </SharingProvider>
        ) : (
          children
        )}
      </PhotosProvider>
    </AttachedProvider>
  );
}

function Loading() {
  return (
    <Layout>
      <p className="loading" role="status">
        Opening the book
      </p>
    </Layout>
  );
}
