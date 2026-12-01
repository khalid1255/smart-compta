import { apiRequest } from './api';
import type { FinancialCompanyOption } from '../types/finance';

export interface AdminClientRecordPayload {
  id: number;
  companyName: string;
  ifNumber: string;
  legalForm: string;
  status: string;
  isArchived?: boolean;
}

export interface AdminClientsListResponse {
  items: AdminClientRecordPayload[];
  total?: number;
  page?: number;
  pageSize?: number;
  totalPages?: number;
}

export function mapAdminClientsToFinanceOptions(
  items: ReadonlyArray<AdminClientRecordPayload>
): FinancialCompanyOption[] {
  const seen = new Set<number>();
  const mapped: FinancialCompanyOption[] = [];

  for (const item of items) {
    if (!item || typeof item.id !== 'number' || seen.has(item.id)) {
      continue;
    }
    if (item.isArchived) {
      continue;
    }
    seen.add(item.id);
    mapped.push({
      id: item.id,
      companyName: item.companyName,
      ifNumber: item.ifNumber,
      legalForm: item.legalForm,
      status: item.status,
      isArchived: Boolean(item.isArchived),
    });
  }

  return mapped;
}

export async function fetchAllFinanceClientOptions(
  requester: <T>(path: string) => Promise<T> = apiRequest
): Promise<FinancialCompanyOption[]> {
  const pageSize = 50;
  const firstPage = await requester<AdminClientsListResponse>(
    `/api/admin/clients?page=1&pageSize=${pageSize}&status=ALL`
  );

  const collected: AdminClientRecordPayload[] = [...(firstPage.items || [])];
  const totalPages = Math.max(1, Number(firstPage.totalPages || 1));

  for (let page = 2; page <= totalPages; page += 1) {
    const nextPage = await requester<AdminClientsListResponse>(
      `/api/admin/clients?page=${page}&pageSize=${pageSize}&status=ALL`
    );
    if (Array.isArray(nextPage.items)) {
      collected.push(...nextPage.items);
    }
  }

  return mapAdminClientsToFinanceOptions(collected);
}
