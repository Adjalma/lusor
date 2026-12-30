from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define
from attrs import field as _attrs_field

from ..models.ai_search_data_mode import AiSearchDataMode
from ..models.ai_search_engine import AiSearchEngine
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.ai_search_citation import AiSearchCitation


T = TypeVar("T", bound="AiSearchData")


@_attrs_define
class AiSearchData:
    """
    Attributes:
        query (str):
        engine (AiSearchEngine):
        answer_text (str):
        citations (list[AiSearchCitation]):
        mentioned_brands (list[str]):
        web_url (str):
        app_url (str):
        mode (AiSearchDataMode | Unset): Present on Google AI Search responses (`ai_mode` or `ai_overview`).
        country (str | Unset):
        lang (str | Unset):
    """

    query: str
    engine: AiSearchEngine
    answer_text: str
    citations: list[AiSearchCitation]
    mentioned_brands: list[str]
    web_url: str
    app_url: str
    mode: AiSearchDataMode | Unset = UNSET
    country: str | Unset = UNSET
    lang: str | Unset = UNSET
    additional_properties: dict[str, Any] = _attrs_field(init=False, factory=dict)

    def to_dict(self) -> dict[str, Any]:
        query = self.query

        engine = self.engine.value

        answer_text = self.answer_text

        citations = []
        for citations_item_data in self.citations:
            citations_item = citations_item_data.to_dict()
            citations.append(citations_item)

        mentioned_brands = self.mentioned_brands

        web_url = self.web_url

        app_url = self.app_url

        mode: str | Unset = UNSET
        if not isinstance(self.mode, Unset):
            mode = self.mode.value

        country = self.country

        lang = self.lang

        field_dict: dict[str, Any] = {}
        field_dict.update(self.additional_properties)
        field_dict.update(
            {
                "query": query,
                "engine": engine,
                "answerText": answer_text,
                "citations": citations,
                "mentionedBrands": mentioned_brands,
                "webUrl": web_url,
                "appUrl": app_url,
            }
        )
        if mode is not UNSET:
            field_dict["mode"] = mode
        if country is not UNSET:
            field_dict["country"] = country
        if lang is not UNSET:
            field_dict["lang"] = lang

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.ai_search_citation import AiSearchCitation  # noqa: PLC0415

        d = dict(src_dict)
        query = d.pop("query")

        engine = AiSearchEngine(d.pop("engine"))

        answer_text = d.pop("answerText")

        citations = []
        _citations = d.pop("citations")
        for citations_item_data in _citations:
            citations_item = AiSearchCitation.from_dict(citations_item_data)

            citations.append(citations_item)

        mentioned_brands = cast(list[str], d.pop("mentionedBrands"))

        web_url = d.pop("webUrl")

        app_url = d.pop("appUrl")

        _mode = d.pop("mode", UNSET)
        mode: AiSearchDataMode | Unset
        if isinstance(_mode, Unset):
            mode = UNSET
        else:
            mode = AiSearchDataMode(_mode)

        country = d.pop("country", UNSET)

        lang = d.pop("lang", UNSET)

        ai_search_data = cls(
            query=query,
            engine=engine,
            answer_text=answer_text,
            citations=citations,
            mentioned_brands=mentioned_brands,
            web_url=web_url,
            app_url=app_url,
            mode=mode,
            country=country,
            lang=lang,
        )

        ai_search_data.additional_properties = d
        return ai_search_data

    @property
    def additional_keys(self) -> list[str]:
        return list(self.additional_properties.keys())

    def __getitem__(self, key: str) -> Any:
        return self.additional_properties[key]

    def __setitem__(self, key: str, value: Any) -> None:
        self.additional_properties[key] = value

    def __delitem__(self, key: str) -> None:
        del self.additional_properties[key]

    def __contains__(self, key: str) -> bool:
        return key in self.additional_properties
