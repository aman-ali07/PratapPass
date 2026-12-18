import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import {
  markAllNotificationsReadAction,
  markOneNotificationReadAction,
} from "@/app/student/actions";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { LoadError } from "@/components/ui/load-error";
import { formatInstant } from "@/lib/format";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Notifications — PratapPass" };

/** A mailbox, not a window: the dashboard keeps five, this keeps the archive. */
const PAGE_SIZE = 100;

export default async function NotificationsPage({
  searchParams,
}: {
  searchParams: Promise<{ read?: string | string[] }>;
}) {
  const params = await searchParams;
  const read = Array.isArray(params.read) ? params.read[0] : params.read;

  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect("/login?next=%2Fstudent%2Fnotifications");
  }

  const { data: notifications, error } = await supabase
    .from("notifications")
    .select("id, title, body, read_at, created_at, application_id")
    .order("created_at", { ascending: false })
    .limit(PAGE_SIZE);

  if (error) {
    console.error("notifications page fetch failed:", error.message, error.code);
  }

  const unread = (notifications ?? []).filter((note) => note.read_at === null).length;

  return (
    <>
      <h1 className="text-2xl font-semibold">Notifications</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        Everything the system has told you about your gate-pass requests, newest first.
      </p>

      {read === "all" && (
        <p
          role="status"
          className="mt-4 rounded-md border border-primary/30 bg-primary/10 px-3 py-2 text-sm text-primary"
        >
          All notifications marked as read.
        </p>
      )}
      {read === "error" && (
        <p
          role="alert"
          className="mt-4 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
        >
          That did not save — the notification is still unread. Try again.
        </p>
      )}

      <Card className="mt-6">
        <CardHeader>
          <CardTitle className="text-base">
            Your messages
            {unread > 0 && (
              <span className="ml-2 font-normal text-muted-foreground">{unread} unread</span>
            )}
          </CardTitle>
          <CardDescription>
            {unread > 0
              ? "Unread messages are marked with a dot and shown in bold."
              : "You are up to date."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {error ? (
            <LoadError title="Your notifications could not be loaded." />
          ) : !notifications?.length ? (
            <p className="text-sm text-muted-foreground">
              Nothing yet. Messages about your applications will appear here.
            </p>
          ) : (
            <>
              {unread > 0 && (
                <form action={markAllNotificationsReadAction} className="mb-3">
                  <Button type="submit" variant="secondary" size="sm" className="min-h-11 sm:min-h-8">
                    Mark all read
                  </Button>
                </form>
              )}
              <ol className="divide-y">
                {notifications.map((note) => {
                  const isUnread = note.read_at === null;
                  return (
                    <li
                      key={note.id}
                      className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2 py-3"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="flex items-center gap-2 text-sm">
                          {isUnread && (
                            <>
                              <span
                                aria-hidden="true"
                                className="inline-block size-1.5 shrink-0 rounded-full bg-primary"
                              />
                              <span className="sr-only">Unread:</span>
                            </>
                          )}
                          <span className={isUnread ? "font-medium" : ""}>{note.title}</span>
                        </p>
                        <p className="text-sm text-muted-foreground">{note.body}</p>
                        <p className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                          <span>{formatInstant(note.created_at)}</span>
                          {note.application_id && (
                            <>
                              <span aria-hidden="true">·</span>
                              <Link
                                href={`/student/requests/${note.application_id}`}
                                className="underline underline-offset-4 hover:text-foreground"
                              >
                                View application
                              </Link>
                            </>
                          )}
                        </p>
                      </div>
                      {isUnread && (
                        <form action={markOneNotificationReadAction}>
                          <input type="hidden" name="notificationId" value={note.id} />
                          <Button
                            type="submit"
                            variant="ghost"
                            size="sm"
                            className="min-h-11 sm:min-h-8"
                          >
                            Mark read
                          </Button>
                        </form>
                      )}
                    </li>
                  );
                })}
              </ol>
              {notifications.length === PAGE_SIZE && (
                <p className="mt-3 text-xs text-muted-foreground">
                  Showing the most recent {PAGE_SIZE} messages.
                </p>
              )}
            </>
          )}
        </CardContent>
      </Card>
    </>
  );
}
