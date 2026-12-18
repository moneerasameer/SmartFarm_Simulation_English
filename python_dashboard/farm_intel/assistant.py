"""Agricultural assistant that answers questions from the analysed farm data.

The assistant is rule-based and works offline: it recognises the intent of a
question, then builds the answer only from the analysis results of the farms
in scope. Every answer lists the evidence used, the assumptions made and the
information that is missing, and it says so when the data cannot answer the
question. It never invents measurements.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Dict, List, Sequence, Tuple

from .analysis import FarmAnalysis

INTENTS: Dict[str, Tuple[str, ...]] = {
    "low_moisture": ("low soil moisture", "dry soil", "soil moisture", "moisture", "dry", "water stress",
                     "رطوبة", "جاف", "جفاف"),
    "best_farm": ("better", "best", "which farm", "compare", "growing conditions", "أفضل", "قارن"),
    "risks": ("risk", "risks", "problem", "problems", "danger", "threat", "issue", "مخاطر", "مشاكل", "خطر"),
    "recommend": ("recommend", "improve", "improvement", "advice", "suggest", "should i", "what to do",
                  "توصي", "تحسين", "نصيحة", "اقتراح"),
    "attention": ("attention", "need help", "crops may", "which crops", "stress", "انتباه", "محاصيل"),
    "harvest": ("harvest", "ready", "mature", "maturity", "حصاد", "نضج", "جاهز"),
    "missing": ("missing", "data quality", "incomplete", "what data", "ناقص", "نواقص"),
    "temperature": ("temperature", "heat", "hot", "cold", "frost", "حرارة", "صقيع"),
    "humidity": ("humidity", "disease", "fungal", "mildew", "رطوبة الجو", "أمراض"),
    "irrigation": ("irrigation", "irrigate", "watering", "pump", "ري", "سقي", "مضخة"),
}


@dataclass
class Answer:
    question: str
    intent: str
    farms: List[str]
    answer: str
    evidence: List[str] = field(default_factory=list)
    assumptions: List[str] = field(default_factory=list)
    missing: List[str] = field(default_factory=list)

    def as_markdown(self) -> str:
        parts = [self.answer]
        if self.evidence:
            parts.append("**Based on the data:**\n" + "\n".join(f"- {e}" for e in self.evidence))
        if self.assumptions:
            parts.append("**Assumptions:**\n" + "\n".join(f"- {a}" for a in self.assumptions))
        if self.missing:
            parts.append("**Missing information:**\n" + "\n".join(f"- {m}" for m in self.missing))
        return "\n\n".join(parts)


def detect_intent(question: str) -> str:
    text = question.lower()
    scores: Dict[str, int] = {}
    for intent, keywords in INTENTS.items():
        for keyword in keywords:
            if re.search(r"[؀-ۿ]", keyword):
                # Arabic: allow attached prefixes and common suffixes,
                # e.g. "المخاطر", "بالري", "للحصاد", "جاهزة".
                pattern = (rf"(^|[^ء-ي])(?:[وبفك]?ال|لل|[وبلفك])?{re.escape(keyword)}"
                           rf"(?:ة|ات|ه|ها|ين)?([^ء-ي]|$)")
            else:
                pattern = rf"(^|\W){re.escape(keyword)}(\W|$)"
            if re.search(pattern, text):
                scores[intent] = scores.get(intent, 0) + len(keyword)
    if not scores:
        return "summary"
    # Specific "why ... low moisture" questions beat the generic "risk" words.
    if "why" in text and "low_moisture" in scores:
        return "low_moisture"
    return max(scores, key=scores.get)


def _farms_in_question(question: str, analyses: Sequence[FarmAnalysis]) -> List[FarmAnalysis]:
    text = question.lower()
    named = [a for a in analyses if a.farm_name and a.farm_name.lower() in text]
    return named or list(analyses)


def _findings(analysis: FarmAnalysis, categories: Sequence[str] = (), severities: Sequence[str] = ()):
    return [f for f in analysis.findings
            if (not categories or f.category in categories) and (not severities or f.severity in severities)]


def _missing_for(analyses: Sequence[FarmAnalysis], keywords: Sequence[str]) -> List[str]:
    items = []
    for a in analyses:
        for m in a.missing:
            if any(k in m.lower() for k in keywords):
                items.append(f"{a.farm_name}: {m}")
    return items


def _assumptions(analyses: Sequence[FarmAnalysis]) -> List[str]:
    seen, items = set(), []
    for a in analyses:
        for text in a.assumptions:
            if text not in seen:
                seen.add(text)
                items.append(text)
    return items[:6]


def ask(question: str, analyses: Sequence[FarmAnalysis]) -> Answer:
    """Answer a question using only the given farm analyses."""
    question = (question or "").strip()
    if not analyses:
        return Answer(question, "none", [], "There is no analysed farm data yet. Upload a dataset or "
                      "enter farm data first, then ask again.")
    intent = detect_intent(question)
    farms = _farms_in_question(question, analyses)
    names = [a.farm_name for a in farms]
    handler = {
        "low_moisture": _answer_moisture, "best_farm": _answer_best, "risks": _answer_risks,
        "recommend": _answer_recommend, "attention": _answer_attention, "harvest": _answer_harvest,
        "missing": _answer_missing, "temperature": _answer_topic, "humidity": _answer_topic,
        "irrigation": _answer_topic,
    }.get(intent, _answer_summary)
    answer = handler(question, intent, farms)
    answer.farms = names
    if not answer.assumptions:
        answer.assumptions = _assumptions(farms)
    return answer


def _answer_moisture(question: str, intent: str, farms: Sequence[FarmAnalysis]) -> Answer:
    lines, evidence = [], []
    for a in farms:
        soil = a.statistics.get("Soil moisture")
        if not soil:
            lines.append(f"**{a.farm_name}**: no soil-moisture data, so this cannot be answered for this farm.")
            continue
        dry = _findings(a, ["Soil moisture"], ["critical", "warning"])
        causes = []
        if any(f.title.startswith("Soil is too dry") for f in dry):
            causes.append("readings are often below the crop's preferred range")
        if _findings(a, ["Irrigation"]) and any("Dry soil without irrigation" == f.title for f in a.findings):
            causes.append("irrigation was not applied while the soil was dry")
        if any(f.title == "Heat stress risk" for f in a.findings):
            causes.append("high temperatures increase evaporation and plant water use")
        if any(f.title == "Very dry air" for f in a.findings):
            causes.append("very dry air increases evaporation")
        if any(f.title == "Long dry spell" for f in a.findings):
            causes.append("there was a long period without rain")
        if any("falling" in f.title and "Soil" in f.title for f in a.findings):
            causes.append("soil moisture shows a falling trend")
        if causes:
            lines.append(f"**{a.farm_name}**: soil moisture is low mainly because " + "; ".join(causes) + ".")
        elif dry:
            lines.append(f"**{a.farm_name}**: soil moisture is low, but the data does not show a clear cause "
                         "(no irrigation, rain or weather data explains it). A sensor check is recommended.")
        else:
            lines.append(f"**{a.farm_name}**: soil moisture is not low - it is mostly within the preferred range.")
        evidence.append(f"{a.farm_name}: soil moisture mean {soil['mean']} %, min {soil['min']} %, "
                        f"latest {soil['latest']} %")
    missing = _missing_for(farms, ["irrigation", "rainfall", "soil moisture"])
    return Answer(question, intent, [], "\n\n".join(lines), evidence, [], missing)


def _answer_best(question: str, intent: str, farms: Sequence[FarmAnalysis]) -> Answer:
    scored = [(a, a.overall_score) for a in farms if a.overall_score is not None]
    if len(scored) < 2:
        return Answer(question, intent, [], "At least two farms with soil, temperature or humidity data are "
                      "needed to compare growing conditions." + (" Only one farm has enough data." if scored else ""))
    scored.sort(key=lambda item: item[1], reverse=True)
    best, best_score = scored[0]
    text = (f"**{best.farm_name}** has the best growing conditions in the data: {best_score:.0f} % of its "
            f"readings fall inside the reference ranges for its crop ({best.crop_profile}).")
    if len(scored) > 1:
        worst, worst_score = scored[-1]
        weakest = min(worst.condition_scores, key=worst.condition_scores.get) if worst.condition_scores else "-"
        text += (f" **{worst.farm_name}** has the weakest conditions ({worst_score:.0f} %), mostly "
                 f"because of {weakest.lower()}.")
    if len({a.crop_profile for a, _ in scored}) > 1:
        text += " The farms grow different crops, so each one is judged against its own crop's needs."
    evidence = [f"{a.farm_name}: " + ", ".join(f"{k} {v:.0f} %" for k, v in a.condition_scores.items())
                for a, _ in scored]
    return Answer(question, intent, [], text, evidence)


def _answer_risks(question: str, intent: str, farms: Sequence[FarmAnalysis]) -> Answer:
    lines, evidence = [], []
    for a in farms:
        risks = _findings(a, severities=["critical", "warning"])
        if not risks:
            lines.append(f"**{a.farm_name}**: no major risk was detected in the available data.")
            continue
        lines.append(f"**{a.farm_name}** - main risks:\n" + "\n".join(
            f"- {'🔴' if f.severity == 'critical' else '🟠'} **{f.title}**: {f.explanation}" for f in risks[:5]))
        evidence += [f"{a.farm_name} - {f.title}: {f.evidence}" for f in risks[:5] if f.evidence]
    return Answer(question, intent, [], "\n\n".join(lines), evidence, [], _missing_for(farms, [""])[:6])


def _answer_recommend(question: str, intent: str, farms: Sequence[FarmAnalysis]) -> Answer:
    lines = []
    for a in farms:
        recs = [f for f in a.findings if f.recommendation and f.severity in ("critical", "warning", "info")]
        if not recs:
            lines.append(f"**{a.farm_name}**: conditions look good; keep monitoring and recording data.")
            continue
        lines.append(f"**{a.farm_name}**:\n" + "\n".join(
            f"{i}. {f.recommendation} *(because: {f.title.lower()})*" for i, f in enumerate(recs[:5], 1)))
        if a.missing:
            lines[-1] += ("\n\nTo get better advice, also record: "
                          + ", ".join(m.split(":")[0] for m in a.missing[:4]) + ".")
    return Answer(question, intent, [], "\n\n".join(lines))


def _answer_attention(question: str, intent: str, farms: Sequence[FarmAnalysis]) -> Answer:
    needing = []
    for a in farms:
        problems = _findings(a, severities=["critical", "warning"])
        if problems:
            needing.append((a, problems))
    if not needing:
        return Answer(question, intent, [], "No crop shows a warning or critical condition in the available data.")
    needing.sort(key=lambda item: (-sum(f.severity == "critical" for f in item[1]), -len(item[1])))
    lines = [f"**{a.crop}** at **{a.farm_name}**: " + ", ".join(f.title.lower() for f in problems[:3])
             for a, problems in needing]
    return Answer(question, intent, [], "These crops need attention (most urgent first):\n\n" + "\n".join(
        f"- {line}" for line in lines))


def _answer_harvest(question: str, intent: str, farms: Sequence[FarmAnalysis]) -> Answer:
    lines, missing = [], []
    for a in farms:
        harvest = a.harvest or {}
        status = harvest.get("status", "unknown")
        if status == "unknown":
            lines.append(f"**{a.farm_name}**: cannot be determined. {harvest.get('explanation', '')}")
            missing.append(f"{a.farm_name}: planting date, crop age or growth stage")
        else:
            lines.append(f"**{a.farm_name}**: **{status}**. {harvest.get('explanation', '')}")
    assumptions = ["Maturity windows are typical values for the crop; the actual date depends on variety, "
                   "climate and management. Confirm by inspecting the crop."]
    return Answer(question, intent, [], "\n\n".join(lines), [], assumptions, missing)


def _answer_missing(question: str, intent: str, farms: Sequence[FarmAnalysis]) -> Answer:
    lines = []
    for a in farms:
        if a.missing:
            lines.append(f"**{a.farm_name}**:\n" + "\n".join(f"- {m}" for m in a.missing))
        else:
            lines.append(f"**{a.farm_name}**: all main types of information are present.")
    return Answer(question, intent, [], "\n\n".join(lines))


def _answer_topic(question: str, intent: str, farms: Sequence[FarmAnalysis]) -> Answer:
    category = {"temperature": "Temperature", "humidity": "Humidity", "irrigation": "Irrigation"}[intent]
    lines, evidence = [], []
    for a in farms:
        found = _findings(a, [category])
        if not found:
            has_data = any(category.lower() in k.lower() for k in a.statistics) or (
                intent == "irrigation" and "Irrigation match" in a.condition_scores)
            lines.append(f"**{a.farm_name}**: " + ("no problem was detected." if has_data else
                                                    f"no {category.lower()} data is available."))
            continue
        lines.append(f"**{a.farm_name}**:\n" + "\n".join(f"- **{f.title}**: {f.explanation}" for f in found))
        evidence += [f"{a.farm_name}: {f.evidence}" for f in found if f.evidence]
    return Answer(question, intent, [], "\n\n".join(lines), evidence, [],
                  _missing_for(farms, [category.lower()]))


def _answer_summary(question: str, intent: str, farms: Sequence[FarmAnalysis]) -> Answer:
    lines = []
    for a in farms:
        counts = {s: sum(f.severity == s for f in a.findings) for s in ("critical", "warning")}
        top = a.findings[0].title if a.findings else "no findings"
        score = f"{a.overall_score:.0f} %" if a.overall_score is not None else "not available"
        lines.append(f"**{a.farm_name}** ({a.crop}, {a.readings} readings): condition score {score}, "
                     f"{counts['critical']} critical and {counts['warning']} warning finding(s); top item: {top}.")
    text = ("I could not match the question to a specific topic, so here is a summary. You can ask about "
            "soil moisture, risks, recommendations, harvest readiness, irrigation, temperature, humidity, "
            "missing data, or which farm is best.\n\n" + "\n".join(f"- {l}" for l in lines))
    return Answer(question, intent, [], text)
