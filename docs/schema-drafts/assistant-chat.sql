CREATE TABLE IF NOT EXISTS public.assistant_chat_state (
 owner_id uuid PRIMARY KEY REFERENCES public.profiles(id),
 profile text NOT NULL DEFAULT 'dirtyharry' CHECK (profile='dirtyharry'),
 stored_session_id text,
 worker_id uuid,
 heartbeat_at timestamptz,
 blocked boolean NOT NULL DEFAULT false
);
ALTER TABLE public.assistant_chat_state ADD COLUMN IF NOT EXISTS interrupt_requested boolean NOT NULL DEFAULT false;
ALTER TABLE public.assistant_chat_state ADD COLUMN IF NOT EXISTS pending_request jsonb;
ALTER TABLE public.assistant_chat_state ADD COLUMN IF NOT EXISTS request_answer jsonb;
CREATE TABLE IF NOT EXISTS public.assistant_chat_messages (
 id uuid PRIMARY KEY,
 owner_id uuid NOT NULL REFERENCES public.profiles(id),
 role text NOT NULL CHECK (role IN ('user','assistant')),
 text text NOT NULL CHECK (length(text) BETWEEN 1 AND 50000),
 status text NOT NULL CHECK (status IN ('queued','running','complete','error','uncertain')),
 page text NOT NULL DEFAULT '',
 parent_id uuid UNIQUE REFERENCES public.assistant_chat_messages(id),
 worker_id uuid,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS assistant_chat_messages_owner_created ON public.assistant_chat_messages(owner_id,created_at);
ALTER TABLE public.assistant_chat_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.assistant_chat_messages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.assistant_chat_state,public.assistant_chat_messages FROM anon, authenticated;
