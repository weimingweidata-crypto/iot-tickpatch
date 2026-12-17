"""知识索引器：抓取文档语料 → 切块 → FTS5 建索引（trigram）。"""
from __future__ import annotations

import logging
import re
from pathlib import Path

from app.infrastructure.ai.orm_models import AiKnowledgeChunkModel, AiKnowledgeDocModel
from app.infrastructure.db import AsyncSessionLocal
from sqlalchemy import delete, select

logger = logging.getLogger("tickpatch.ai.knowledge")

ROOT = Path(__file__).resolve().parents[4]

_SOURCES: list[str] = [
    "frontend/public/onboarding-guide.html",
    "docs/Claude_Code_MCP_接入使用指南.html",
    "docs/mcp-demo.md",
    "doc/DDD_软件开发与AI编码规范.md",
    "doc/TickPatch_V2_全栈技术架构与从0到N开发指南.md",
]

_TAG_RE = re.compile(r"<[^>]+>")
_CHUNK_MIN, _CHUNK_MAX = 500, 1000


def _strip_html(raw: str) -> tuple[str, str]:
    title = ""
    m = re.search(r"<title>(.*?)</title>", raw, re.S)
    if m:
        title = _TAG_RE.sub("", m.group(1)).strip()
    text = re.sub(r"<(script|style)[^>]*>.*?</\1>", "", raw, flags=re.S | re.I)
    text = _TAG_RE.sub("\n", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    lines = [ln.strip() for ln in text.splitlines()]
    return title, "\n".join(ln for ln in lines if ln)


def _split_chunks(text: str) -> list[tuple[str, str]]:
    """按标题（# 或 XX.）切块，块长 500–1000 字。"""
    sections: list[tuple[str, str]] = []
    current_heading, buf = "", []
    for ln in text.splitlines():
        is_heading = bool(re.match(r"^#{1,4}\s", ln)) or bool(re.match(r"^\d{1,2}[\.、]\s*\S", ln))
        if is_heading and buf:
            sections.append((current_heading, "\n".join(buf)))
            current_heading, buf = ln.lstrip("# ").strip(), []
        elif is_heading:
            current_heading = ln.lstrip("# ").strip()
        else:
            buf.append(ln)
    if buf:
        sections.append((current_heading, "\n".join(buf)))

    chunks: list[tuple[str, str]] = []
    for heading, body in sections:
        body = body.strip()
        if len(body) < 50:
            continue
        for i in range(0, len(body), _CHUNK_MAX):
            piece = body[i : i + _CHUNK_MAX]
            if len(piece) >= _CHUNK_MIN or i == 0:
                chunks.append((heading[:200], piece))
    return chunks[:80]  # 单文档上限


async def rebuild_knowledge_index(force: bool = False) -> dict:
    """按 mtime 增量重建；force=True 全量。返回统计。"""
    docs_indexed = chunks_created = 0
    async with AsyncSessionLocal() as session:
        for rel in _SOURCES:
            path = ROOT / rel
            if not path.is_file():
                continue
            mtime = path.stat().st_mtime
            existing = (
                await session.execute(select(AiKnowledgeDocModel).where(AiKnowledgeDocModel.source_path == rel))
            ).scalar_one_or_none()
            if existing and not force and existing.mtime >= mtime:
                continue
            raw = path.read_text(encoding="utf-8", errors="replace")
            if path.suffix == ".html":
                title, text = _strip_html(raw)
            else:
                title, text = path.stem, raw
            chunks = _split_chunks(text)
            if existing:
                await session.execute(delete(AiKnowledgeChunkModel).where(AiKnowledgeChunkModel.doc_id == existing.id))
                existing.title = title or path.stem
                existing.mtime = mtime
                existing.chunk_count = len(chunks)
                doc_id = existing.id
            else:
                doc = AiKnowledgeDocModel(source_path=rel, title=title or path.stem, mtime=mtime, chunk_count=len(chunks))
                session.add(doc)
                await session.flush()
                doc_id = doc.id
            for ordinal, (heading, content) in enumerate(chunks):
                session.add(AiKnowledgeChunkModel(doc_id=doc_id, heading=heading, content=content, ordinal=ordinal))
            docs_indexed += 1
            chunks_created += len(chunks)
        await session.commit()

        # 仅在 SQLite 模式下重建 FTS5 虚表；PostgreSQL 模式直接使用 ai_knowledge_chunk 主表检索
        if docs_indexed:
            from app.infrastructure.db import is_sqlite_engine

            if is_sqlite_engine():
                from sqlalchemy import text as sql_text

                await session.execute(sql_text("DELETE FROM ai_knowledge_chunk_fts"))
                rows = (
                    await session.execute(
                        select(
                            AiKnowledgeDocModel.title,
                            AiKnowledgeChunkModel.heading,
                            AiKnowledgeChunkModel.content,
                            AiKnowledgeChunkModel.id,
                        ).join(AiKnowledgeDocModel, AiKnowledgeDocModel.id == AiKnowledgeChunkModel.doc_id)
                    )
                ).all()
                for title, heading, content, cid in rows:
                    await session.execute(
                        sql_text("INSERT INTO ai_knowledge_chunk_fts(rowid, title, heading, content) VALUES (:rid, :t, :h, :c)"),
                        {"rid": cid, "t": title or "", "h": heading or "", "c": content or ""},
                    )
                await session.commit()
    logger.info("知识索引完成：docs=%s chunks=%s", docs_indexed, chunks_created)
    return {"docsIndexed": docs_indexed, "chunksCreated": chunks_created}
