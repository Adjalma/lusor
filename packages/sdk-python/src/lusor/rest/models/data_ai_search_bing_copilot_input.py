from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar, cast
from uuid import UUID

from attrs import define as _attrs_define
from attrs import field as _attrs_field

from ..models.data_read_platform_preference import DataReadPlatformPreference
from ..types import UNSET, Unset

T = TypeVar("T", bound="DataAiSearchBingCopilotInput")


@_attrs_define
class DataAiSearchBingCopilotInput:
    """
    Attributes:
        query (str): Search prompt to run on Bing Copilot Search.
        country (str | Unset): Two-letter ISO country code (`cc`). Default: 'us'.
        lang (str | Unset): Language code (`setlang`). Default: 'en'.
        platform (DataReadPlatformPreference | Unset): Preferred mobile browser platform for Tier 2 stealth reads.
            `auto` routes to an idle Cloud iPhone Safari session and overflows to Cloud Android when busy.
        fresh (bool | Unset): Set true to bypass the 5-minute response cache and run a live browser read. Default:
            False.
        brands (list[str] | Unset): Optional brand or domain terms to highlight in `mentionedBrands`.
        workspace_id (UUID | Unset): Optional workspace UUID for credentials that can access multiple workspaces.
    """

    query: str
    country: str | Unset = "us"
    lang: str | Unset = "en"
    platform: DataReadPlatformPreference | Unset = UNSET
    fresh: bool | Unset = False
    brands: list[str] | Unset = UNSET
    workspace_id: UUID | Unset = UNSET
    additional_properties: dict[str, Any] = _attrs_field(init=False, factory=dict)

    def to_dict(self) -> dict[str, Any]:
        query = self.query

        country = self.country

        lang = self.lang

        platform: str | Unset = UNSET
        if not isinstance(self.platform, Unset):
            platform = self.platform.value

        fresh = self.fresh

        brands: list[str] | Unset = UNSET
        if not isinstance(self.brands, Unset):
            brands = self.brands

        workspace_id: str | Unset = UNSET
        if not isinstance(self.workspace_id, Unset):
            workspace_id = str(self.workspace_id)

        field_dict: dict[str, Any] = {}
        field_dict.update(self.additional_properties)
        field_dict.update(
            {
                "query": query,
            }
        )
        if country is not UNSET:
            field_dict["country"] = country
        if lang is not UNSET:
            field_dict["lang"] = lang
        if platform is not UNSET:
            field_dict["platform"] = platform
        if fresh is not UNSET:
            field_dict["fresh"] = fresh
        if brands is not UNSET:
            field_dict["brands"] = brands
        if workspace_id is not UNSET:
            field_dict["workspaceId"] = workspace_id

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        query = d.pop("query")

        country = d.pop("country", UNSET)

        lang = d.pop("lang", UNSET)

        _platform = d.pop("platform", UNSET)
        platform: DataReadPlatformPreference | Unset
        if isinstance(_platform, Unset):
            platform = UNSET
        else:
            platform = DataReadPlatformPreference(_platform)

        fresh = d.pop("fresh", UNSET)

        brands = cast(list[str], d.pop("brands", UNSET))

        _workspace_id = d.pop("workspaceId", UNSET)
        workspace_id: UUID | Unset
        if isinstance(_workspace_id, Unset):
            workspace_id = UNSET
        else:
            workspace_id = UUID(_workspace_id)

        data_ai_search_bing_copilot_input = cls(
            query=query,
            country=country,
            lang=lang,
            platform=platform,
            fresh=fresh,
            brands=brands,
            workspace_id=workspace_id,
        )

        data_ai_search_bing_copilot_input.additional_properties = d
        return data_ai_search_bing_copilot_input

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
