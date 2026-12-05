import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { Governance } from "../../server/src/core/governance_service.ts";
import { api, type Catalog } from "./api.ts";
import { ErrorText, Modal } from "./ui.tsx";

export type Term = ReturnType<Governance["businessTerms"]["listActive"]>[number];
export function memberLink(cat: Catalog, id: string) {
  if (cat.domains.some((d) => d.id === id)) return `/catalog?domain=${encodeURIComponent(id)}`;
  return `/catalog?member=${encodeURIComponent(id)}`;
}
export function TermModal({
  cat,
  term,
  feedback,
  close,
  saved,
}: {
  cat: Catalog;
  term?: Term;
  feedback?: { topic_key: string; status?: string; entries: { ask: string; detail: string }[] };
  close: () => void;
  saved?: () => void;
}) {
  const [name, setName] = useState(term?.name ?? feedback?.entries[0]?.ask ?? "");
  const [context, setContext] = useState(
    term?.context ??
      feedback?.entries
        .map((e) => e.detail)
        .filter(Boolean)
        .join("\n")
        .slice(0, 8000) ??
      "",
  );
  const [definition, setDefinition] = useState(term?.definition ?? "");
  const [aliases, setAliases] = useState(term?.aliases.join("，") ?? "");
  const [members, setMembers] = useState(term?.members ?? []);
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<unknown>();
  const cache = useQueryClient();
  return (
    <Modal title={term ? "编辑业务术语" : "新建业务术语"} onClose={close}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(undefined);
          try {
            await api(
              term ? `/api/terms/${term.id}` : "/api/terms",
              {
                name,
                context,
                definition,
                aliases: aliases
                  .split(/[,，\n]/)
                  .map((a) => a.trim())
                  .filter(Boolean),
                members,
                feedback_topic_key: feedback?.status === "open" ? feedback.topic_key : undefined,
              },
              term ? "PATCH" : "POST",
            );
            await Promise.all(
              ["/api/terms", "/api/terms?scope=admin"].map((url) =>
                cache.invalidateQueries({ queryKey: [url] }),
              ),
            );
            saved?.();
            close();
          } catch (e) {
            setError(e);
          } finally {
            setBusy(false);
          }
        }}
      >
        <label>
          术语名称
          <input required maxLength={300} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          定义
          <textarea
            aria-label="定义"
            required
            maxLength={8000}
            value={definition}
            onChange={(e) => setDefinition(e.target.value)}
          />
        </label>
        <label>
          业务背景
          <textarea
            aria-label="业务背景"
            maxLength={8000}
            value={context}
            onChange={(e) => setContext(e.target.value)}
          />
        </label>
        <label>
          别名（逗号分隔）
          <input value={aliases} onChange={(e) => setAliases(e.target.value)} />
        </label>
        <fieldset>
          <legend>关联成员</legend>
          <input
            type="search"
            aria-label="搜索成员"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索名称或 ID"
          />
          <div className="choice-list">
            {[...cat.measures, ...cat.dimensions, ...cat.domains]
              .filter((m) => (m.title + m.id).toLowerCase().includes(search.trim().toLowerCase()))
              .map((m) => (
                <label className="check" key={m.id}>
                  <input
                    type="checkbox"
                    checked={members.includes(m.id)}
                    onChange={(e) =>
                      setMembers(
                        e.target.checked ? [...members, m.id] : members.filter((id) => id !== m.id),
                      )
                    }
                  />
                  {m.title} <small>{m.id}</small>
                </label>
              ))}
          </div>
        </fieldset>
        <ErrorText error={error} />
        <button className="primary" disabled={busy} type="submit">
          保存术语
        </button>
      </form>
    </Modal>
  );
}
