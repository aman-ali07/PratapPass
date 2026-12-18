import Link from "next/link";

import { AppFooter } from "@/components/layout/app-footer";
import { AppHeader } from "@/components/layout/app-header";
import { InstallPrompt } from "@/components/pwa/install-prompt";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

const steps = [
  {
    title: "Apply",
    body: "Choose a personal, medical, or emergency reason and attach a document when the rule requires one.",
  },
  {
    title: "Review",
    body: "Faculty, then the HOD, decide in the chain configured for the student's department. Emergency requests go straight to the HOD.",
  },
  {
    title: "Pass issued",
    body: "Final approval issues a QR gate pass with a validity window tied to the departure time.",
  },
  {
    title: "Gate",
    body: "Security verifies the QR at the gate and records exit and return. Returning completes the request.",
  },
];

const roles = [
  {
    title: "Students",
    body: "Register with a roll number, apply online, upload a medical document when asked, answer information requests, and track every decision.",
  },
  {
    title: "Faculty and HOD",
    body: "Work a department-scoped review queue, preview documents through audited links, and decide with remarks that stay on the record.",
  },
  {
    title: "Security",
    body: "Verify a pass from any phone camera, then record the actual exit and return times at the gate.",
  },
  {
    title: "Administration",
    body: "Manage departments, staff accounts, and approval rules, and read analytics and an append-only audit trail.",
  },
];

const guarantees = [
  {
    title: "Authorization lives in Postgres",
    body: "Row-level security and workflow functions re-check the actor's role, department, chain position, and application state on every transition. The browser has no direct path to change a status.",
  },
  {
    title: "Medical documents stay private",
    body: "Uploads live in a private storage bucket and are reachable only through audited, short-lived signed URLs. No document is ever served from a public link.",
  },
  {
    title: "The QR reveals the minimum",
    body: "A pass encodes a verification link whose token is derived server-side; only its hash is stored. The gate page shows holder, department, validity window, and exit state — never the reason or medical details.",
  },
];

export default function Home() {
  return (
    <div className="flex min-h-svh flex-col">
      <AppHeader
        right={
          <Button
            render={<Link href="/login" />}
            variant="secondary"
            size="sm"
            className="px-3"
          >
            Sign in
          </Button>
        }
      />

      <main id="main-content" className="flex-1">
        <section className="bg-primary bg-hero-scrim text-primary-foreground">
          <div className="mx-auto w-full max-w-5xl px-4 py-16 sm:py-20">
            <p className="text-sm font-medium text-primary-foreground/70">
              Maharana Pratap Group of Institutions, Kanpur
            </p>
            <h1 className="mt-3 max-w-4xl text-balance text-3xl font-semibold leading-tight sm:text-4xl">
              Gate passes and medical approvals, without the paper.
            </h1>
            <p className="mt-4 max-w-2xl text-base text-primary-foreground/85">
              PratapPass replaces the paper gate-pass process. Students apply online, faculty and
              HODs decide through a configurable chain, and security verifies a QR pass at the gate.
              Every decision and gate event is recorded.
            </p>
            <div className="mt-8 grid gap-3 sm:grid-cols-2">
              <div className="rounded-lg border border-primary-foreground/20 bg-primary-foreground/5 p-4">
                <p className="text-sm font-semibold">Students</p>
                <p className="mt-1 text-sm text-primary-foreground/75">
                  Register once with your roll number and email, then apply online and track every
                  decision.
                </p>
                <Button
                  render={<Link href="/register" />}
                  size="lg"
                  className="mt-3 bg-brand-gold-gradient px-5 text-accent-foreground hover:brightness-105 focus-visible:ring-primary-foreground/60"
                >
                  Create a student account
                </Button>
              </div>

              <div className="rounded-lg border border-primary-foreground/20 bg-primary-foreground/5 p-4">
                <p className="text-sm font-semibold">Faculty, HOD, security &amp; admin</p>
                <p className="mt-1 text-sm text-primary-foreground/75">
                  No self-registration — sign in with the account the administration provisioned for
                  you.
                </p>
                <Button
                  render={<Link href="/login" />}
                  variant="outline"
                  size="lg"
                  className="mt-3 border-primary-foreground/40 bg-transparent px-5 text-primary-foreground hover:bg-primary-foreground/10 hover:text-primary-foreground"
                >
                  Sign in to your portal
                </Button>
              </div>
            </div>
            <p className="mt-3 text-sm text-primary-foreground/60">
              Already have an account?{" "}
              <Link
                href="/login"
                className="font-medium underline underline-offset-4 hover:text-primary-foreground"
              >
                Sign in
              </Link>{" "}
              — students and staff use the same sign-in.
            </p>
          </div>
        </section>

        <InstallPrompt />

        <section aria-labelledby="flow-heading" className="mx-auto w-full max-w-5xl px-4 py-14">
          <h2 id="flow-heading" className="text-2xl font-semibold">
            How a request moves
          </h2>
          <p className="mt-2 max-w-2xl text-muted-foreground">
            One path from application to gate, with a decision and an audit row at every step.
          </p>
          <ol className="mt-8 grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
            {steps.map((step, index) => (
              <li key={step.title}>
                <div
                  className="bg-brand-gold-gradient flex size-8 items-center justify-center rounded-md text-sm font-semibold text-accent-foreground"
                  aria-hidden="true"
                >
                  {index + 1}
                </div>
                <h3 className="mt-3 text-base font-semibold">{step.title}</h3>
                <p className="mt-1 text-sm text-muted-foreground">{step.body}</p>
              </li>
            ))}
          </ol>
        </section>

        <section aria-labelledby="roles-heading" className="bg-secondary/40">
          <div className="mx-auto w-full max-w-5xl px-4 py-14">
            <h2 id="roles-heading" className="text-2xl font-semibold">
              One system, four roles
            </h2>
            <p className="mt-2 max-w-2xl text-muted-foreground">
              Each portal shows only what that role needs, enforced by the database rather than the
              screen.
            </p>
            <div className="mt-8 grid gap-4 sm:grid-cols-2">
              {roles.map((role) => (
                <Card key={role.title}>
                  <CardHeader>
                    <CardTitle className="text-base">{role.title}</CardTitle>
                    <CardDescription>{role.body}</CardDescription>
                  </CardHeader>
                </Card>
              ))}
            </div>
          </div>
        </section>

        <section aria-labelledby="security-heading" className="mx-auto w-full max-w-5xl px-4 py-14">
          <h2 id="security-heading" className="text-2xl font-semibold">
            Security is enforced in the database
          </h2>
          <p className="mt-2 max-w-2xl text-muted-foreground">
            Approvals, document access, and gate verification are decided by Postgres functions
            that check the session, not by the interface.
          </p>
          <div className="mt-8 grid gap-4 md:grid-cols-3">
            {guarantees.map((item) => (
              <Card key={item.title}>
                <CardHeader>
                  <CardTitle className="text-base">{item.title}</CardTitle>
                  <CardDescription>{item.body}</CardDescription>
                </CardHeader>
              </Card>
            ))}
          </div>
        </section>

        <section aria-labelledby="cta-heading" className="border-t border-border bg-secondary/40">
          <div className="mx-auto w-full max-w-5xl px-4 py-12">
            <h2 id="cta-heading" className="text-2xl font-semibold">
              Ready when you are
            </h2>
            <p className="mt-2 max-w-2xl text-muted-foreground">
              Sign in with your institutional account. New students can create an account with
              their roll number and email.
            </p>
            <div className="mt-6 flex flex-wrap gap-3">
              <Button render={<Link href="/login" />} size="lg" className="px-5">
                Sign in
              </Button>
              <Button
                render={<Link href="/register" />}
                variant="secondary"
                size="lg"
                className="px-5"
              >
                Register as a student
              </Button>
            </div>
          </div>
        </section>
      </main>

      <AppFooter />
    </div>
  );
}
