'use client';

import { useEffect, useSyncExternalStore } from 'react';
import { createClient } from '@/lib/supabase/client';
import type { User } from '@supabase/supabase-js';
import type { Role } from '@/lib/constants/roles';

interface AuthUser {
  user: User | null;
  role: Role | null;
  fullName: string | null;
  loading: boolean;
}

/**
 * ТЗ docx 27.12.26 (п.4): «хто увійшов» — один спільний стан на всю вкладку. Раніше кожен
 * виклик useAuth (бокове меню, мобільне меню, сама сторінка) окремо питав Supabase — по
 * шість запитів на кожне відкриття сторінки. Тепер запит один; далі роль береться з памʼяті
 * й тихо перечитується, якщо їй понад хвилину (роль міг змінити Суперадмін).
 * Права це не послаблює: їх перевіряє сервер, тут — лише показ кнопок.
 */
const INITIAL: AuthUser = { user: null, role: null, fullName: null, loading: true };
const REVALIDATE_MS = 60_000;

let state: AuthUser = INITIAL;
let loadedAt = 0;
let inflight: Promise<void> | null = null;
/** Зростає при виході/зміні користувача — відповідь для попереднього відкидаємо. */
let generation = 0;
let watching = false;
const listeners = new Set<() => void>();

function setState(next: AuthUser) {
  state = next;
  listeners.forEach((notify) => notify());
}

function reset() {
  generation++;
  loadedAt = 0;
  inflight = null;
  setState(INITIAL);
}

async function fetchAuth(gen: number): Promise<void> {
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  const profile = user
    ? (await supabase.from('profiles').select('role, full_name').eq('id', user.id).single()).data
    : null;
  if (gen !== generation) return;
  // Профіль не прочитався (збій мережі) — лишаємо відоме про цього ж користувача.
  const known = user && state.user?.id === user.id ? state : INITIAL;
  setState({
    user,
    role: (profile?.role as Role | undefined) ?? known.role,
    fullName: profile ? profile.full_name : known.fullName,
    loading: false,
  });
  loadedAt = user && !profile ? 0 : Date.now();
}

function load(): Promise<void> {
  if (inflight) return inflight;
  const run = fetchAuth(generation).finally(() => { if (inflight === run) inflight = null; });
  inflight = run;
  return run;
}

/** Одна підписка на вхід/вихід — на весь час життя вкладки. */
function watchAuth() {
  if (watching) return;
  watching = true;
  createClient().auth.onAuthStateChange((event, session) => {
    const id = session?.user?.id ?? null;
    if (!id) {
      if (event === 'SIGNED_OUT') reset();
      return;
    }
    const switched = state.user !== null && state.user.id !== id;
    if (switched) reset();
    // Запит — поза обробником: виклик supabase всередині нього блокує сам себе.
    if (switched || event === 'USER_UPDATED') setTimeout(() => { void load(); }, 0);
  });
}

function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
}

export function useAuth(): AuthUser {
  const auth = useSyncExternalStore(subscribe, () => state, () => INITIAL);

  useEffect(() => {
    watchAuth();
    if (Date.now() - loadedAt > REVALIDATE_MS) void load();
  }, []);

  return auth;
}
