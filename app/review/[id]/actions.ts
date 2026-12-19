"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import {
  LIMITS,
  UNSAFE_PAYLOAD_MESSAGE,
  capPlainText,
  containsUnsafePayload,
  isUuid,
  isValidAnchor,
  readNoteField,
  readStringField,
} from "@/lib/review/validation";
import { RATE_LIMIT_MESSAGE, checkRateLimit } from "@/lib/review/rateLimit";

/**
 * Every write here goes through the caller's own session, so row level
 * security is the authority on who may do what. The checks in this file are
 * about giving a useful message, not about holding the gate.
 */

async function me() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  /* Your own accounts row is always readable under select-own-or-master, and
     it is the only place some accounts carry a real name: the agency login has
     nothing in its auth metadata, so the old fallback signed its notes
     "940digital". The name is stored on the note itself, because reading it
     back off accounts later would show a client their own name and a blank
     beside everybody else's. */
  let name: string | null = null;

  if (user) {
    const { data: account } = await supabase
      .from("accounts")
      .select("display_name")
      .eq("id", user.id)
      .maybeSingle();
    name = account?.display_name ?? null;
  }

  const resolved =
    name ||
    (user?.user_metadata?.display_name as string | undefined) ||
    user?.email?.split("@")[0] ||
    "Someone";

  return { supabase, user, name: resolved };
}

const BAD_LINK = "That link is not valid. Reload the review and try again.";

/** Reads the named fields as UUIDs, or says which one was wrong. */
function readIds<K extends string>(
  formData: FormData,
  keys: readonly K[]
): { ok: true; ids: Record<K, string> } | { ok: false; error: string } {
  const ids = {} as Record<K, string>;
  for (const key of keys) {
    const field = readStringField(formData, key);
    if (!field.ok || !isUuid(field.value)) return { ok: false, error: BAD_LINK };
    ids[key] = field.value;
  }
  return { ok: true, ids };
}

export async function addThread(formData: FormData) {
  /* Shape first: nothing below talks to the database until every field is
     known to be the right kind of value. */
  const idCheck = readIds(formData, ["reviewId", "pageId"] as const);
  if (!idCheck.ok) return { error: idCheck.error };
  const { reviewId, pageId } = idCheck.ids;

  const anchorField = readStringField(formData, "anchor");
  if (!anchorField.ok) return { error: anchorField.error };
  const anchor = anchorField.value;
  if (!anchor) return { error: "Pick something on the page first." };
  if (!isValidAnchor(anchor)) return { error: "Pick something on the page first." };

  const bodyField = readNoteField(formData, "body", LIMITS.body);
  if (!bodyField.ok) return { error: bodyField.error };
  const originalField = readNoteField(formData, "originalText", LIMITS.originalText);
  if (!originalField.ok) return { error: originalField.error };
  const suggestedField = readNoteField(formData, "suggestedText", LIMITS.suggestedText);
  if (!suggestedField.ok) return { error: suggestedField.error };
  const labelField = readStringField(formData, "anchorLabel");
  if (!labelField.ok) return { error: labelField.error };
  /* The label is generated from the page, not typed, so it is capped rather
     than refused. It is still screened like everything else. */
  const anchorLabel = capPlainText(labelField.value, LIMITS.anchorLabel);
  if (containsUnsafePayload(anchorLabel)) return { error: UNSAFE_PAYLOAD_MESSAGE };

  const body = bodyField.value;
  const original = originalField.value;
  const suggestedRaw = suggestedField.value;

  /* A note with neither words nor a rewrite is not feedback */
  const suggested = suggestedRaw && suggestedRaw !== original ? suggestedRaw : null;
  if (!body && !suggested) {
    return { error: "Add a note, or change the wording, before sending." };
  }

  const { supabase, user, name } = await me();
  if (!user) return { error: "Please sign in again." };
  if (!checkRateLimit(user.id)) return { error: RATE_LIMIT_MESSAGE };

  /* The page has to belong to the review named, so a caller cannot pin a note
     on one review while revalidating another. */
  const { data: page } = await supabase
    .from("rv_pages")
    .select("id")
    .eq("id", pageId)
    .eq("review_id", reviewId)
    .maybeSingle();
  if (!page) return { error: "That page is not part of this review." };

  const { data: thread, error } = await supabase
    .from("rv_threads")
    .insert({
      page_id: pageId,
      anchor,
      anchor_label: anchorLabel,
      original_text: original || null,
      suggested_text: suggested,
      created_by: user.id,
      author_name: name,
    })
    .select("id")
    .single();

  if (error || !thread) return { error: "Could not save that. Try again." };

  if (body) {
    const { error: msgError } = await supabase.from("rv_messages").insert({
      thread_id: thread.id,
      body,
      created_by: user.id,
      author_name: name,
    });
    /* The thread is already saved, so this is not a failure to report as one:
       say the words did not stick and leave the mark on the page, rather than
       silently dropping what they wrote and showing an empty note. */
    if (msgError) {
      revalidatePath(`/review/${reviewId}`);
      return { error: "Saved the mark, but the note did not send. Add it again on the thread." };
    }
  }

  revalidatePath(`/review/${reviewId}`);
  return { ok: true, id: thread.id };
}

export async function addMessage(formData: FormData) {
  const idCheck = readIds(formData, ["threadId", "reviewId"] as const);
  if (!idCheck.ok) return { error: idCheck.error };
  const { threadId, reviewId } = idCheck.ids;

  const bodyField = readNoteField(formData, "body", LIMITS.body);
  if (!bodyField.ok) return { error: bodyField.error };
  const body = bodyField.value;
  if (!body) return { error: "Nothing to send." };

  const { supabase, user, name } = await me();
  if (!user) return { error: "Please sign in again." };
  if (!checkRateLimit(user.id)) return { error: RATE_LIMIT_MESSAGE };

  const { error } = await supabase
    .from("rv_messages")
    .insert({ thread_id: threadId, body, created_by: user.id, author_name: name });

  if (error) return { error: "Could not send that. Try again." };
  revalidatePath(`/review/${reviewId}`);
  return { ok: true };
}

export async function setThreadStatus(formData: FormData) {
  const idCheck = readIds(formData, ["threadId", "reviewId"] as const);
  if (!idCheck.ok) return { error: idCheck.error };
  const { threadId, reviewId } = idCheck.ids;

  const statusField = readStringField(formData, "status");
  const status = statusField.ok ? statusField.value : "";
  if (!["open", "accepted", "declined", "resolved"].includes(status)) {
    return { error: "Unknown status." };
  }

  const { supabase, user } = await me();
  if (!user) return { error: "Please sign in again." };

  const { error } = await supabase
    .from("rv_threads")
    .update({ status, updated_at: new Date().toISOString() })
    .eq("id", threadId);

  /* Only the master account has an update policy for someone else's thread,
     so a client clicking this gets a quiet no-op rather than a change. */
  if (error) return { error: "Could not change that. Try again." };
  revalidatePath(`/review/${reviewId}`);
  return { ok: true };
}

export async function updateThreadSuggestion(formData: FormData) {
  const idCheck = readIds(formData, ["threadId", "reviewId"] as const);
  if (!idCheck.ok) return { error: idCheck.error };
  const { threadId, reviewId } = idCheck.ids;

  const suggestedField = readNoteField(formData, "suggestedText", LIMITS.suggestedText);
  if (!suggestedField.ok) return { error: suggestedField.error };
  const suggested = suggestedField.value;

  const { supabase, user } = await me();
  if (!user) return { error: "Please sign in again." };
  if (!checkRateLimit(user.id)) return { error: RATE_LIMIT_MESSAGE };

  const { error } = await supabase
    .from("rv_threads")
    .update({ suggested_text: suggested || null, updated_at: new Date().toISOString() })
    .eq("id", threadId);

  if (error) return { error: "Could not save that. Try again." };
  revalidatePath(`/review/${reviewId}`);
  return { ok: true };
}

/**
 * Removes a note and everything said under it. The row level security policy
 * allows the author or the agency account and nobody else, so a client can
 * take back their own note but never somebody else's.
 */
export async function deleteThread(formData: FormData) {
  const idCheck = readIds(formData, ["threadId", "reviewId"] as const);
  if (!idCheck.ok) return { error: idCheck.error };
  const { threadId, reviewId } = idCheck.ids;

  const { supabase, user } = await me();
  if (!user) return { error: "Please sign in again." };

  const { error } = await supabase.from("rv_threads").delete().eq("id", threadId);
  if (error) return { error: "Could not delete that. Try again." };

  revalidatePath(`/review/${reviewId}`);
  return { ok: true };
}

/** Removes one reply, leaving the note and the rest of the thread alone. */
export async function deleteMessage(formData: FormData) {
  const idCheck = readIds(formData, ["messageId", "reviewId"] as const);
  if (!idCheck.ok) return { error: idCheck.error };
  const { messageId, reviewId } = idCheck.ids;

  const { supabase, user } = await me();
  if (!user) return { error: "Please sign in again." };

  const { error } = await supabase.from("rv_messages").delete().eq("id", messageId);
  if (error) return { error: "Could not delete that. Try again." };

  revalidatePath(`/review/${reviewId}`);
  return { ok: true };
}
