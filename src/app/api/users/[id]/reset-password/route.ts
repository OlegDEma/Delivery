import { NextRequest, NextResponse } from 'next/server';
import { createServiceClient } from '@/lib/supabase/server';
import { isUuid } from '@/lib/validators/common';
import { requireRole } from '@/lib/auth/guards';
import { ROLES } from '@/lib/constants/roles';

// POST /api/users/[id]/reset-password — super_admin only, returns new password
export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const guard = await requireRole([ROLES.SUPER_ADMIN]);
  if (!guard.ok) return guard.response;

  const { id } = await params;
  if (!isUuid(id)) return NextResponse.json({ error: 'Невалідний id' }, { status: 400 });

  // Generate random 12-char password (alphanumeric + safe symbols)
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789!@#$%';
  let newPassword = '';
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  for (let i = 0; i < 12; i++) {
    newPassword += alphabet[bytes[i] % alphabet.length];
  }

  // Update password via service client
  const serviceClient = await createServiceClient();
  const { error } = await serviceClient.auth.admin.updateUserById(id, {
    password: newPassword,
  });

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ password: newPassword });
}
