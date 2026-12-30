from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar, cast
from uuid import UUID

from attrs import define as _attrs_define
from attrs import field as _attrs_field

from ..models.data_ai_search_google_input_mode import DataAiSearchGoogleInputMode
from ..models.data_read_platform_preference import DataReadPlatformPreference
from ..types import UNSET, Unset

T = TypeVar("T", bound="DataAiSearchGoogleInput")


@_attrs_define
class DataAiSearchGoogleInput:
    """
    Attributes:
        query (str): Search prompt to run on Google AI Mode or Google Mobile AI Overviews.
        mode (DataAiSearchGoogleInputMode | Unset): Query Google AI Mode (`ai_mode`) or Mobile AI Overviews
            (`ai_overview`). Default: DataAiSearchGoogleInputMode.AI_MODE.
        country (str | Unset): Two-letter ISO country code (`gl`). Default: 'us'.
        lang (str | Unset): Language code (`hl`). Default: 'en'.
        platform (DataReadPlatformPreference | Unset): Preferred mobile browser platform for Tier 2 stealth reads.
            `auto` routes to an idle Cloud iPhone Safari session and overflows to Cloud Android when busy.
        fresh (bool | Unset): Set true to bypass the 5-minute response cache and run a live browser read. Default:
            False.
        brands (list[str] | Unset): Optional brand or domain terms to highlight in `mentionedBrands`.
        workspace_id (UUID | Unset): Optional workspace UUID for credentials that can access multiple workspaces.
    """

    query: str
    mode: DataAiSearchGoogleInputMode | Unset = DataAiSearchGoogleInputMode.AI_MODE
    country: str | Unset = "us"
    lang: str | Unset = "en"
    platform: DataReadPlatformPreference | Unset = UNSET
    fresh: bool | Unset = False
    brands: list[str] | Unset = UNSET
    workspace_id: UUID | Unset = UNSET
    additional_properties: dict[str, Any] = _attrs_field(init=False, factory=dict)

    def to_dict(self) -> dict[str, Any]:
        query = self.query

        mode: str | Unset = UNSET
        if not isinstance(self.mode, Unset):
            mode = self.mode.value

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
        if mode is not UNSET:
            field_dict["mode"] = mode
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

        _mode = d.pop("mode", UNSET)
        mode: DataAiSearchGoogleInputMode | Unset
        if isinstance(_mode, Unset):
            mode = UNSET
        else:
            mode = DataAiSearchGoogleInputMode(_mode)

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

        data_ai_search_google_input = cls(
            query=query,
            mode=mode,
            country=country,
            lang=lang,
            platform=platform,
            fresh=fresh,
            brands=brands,
            workspace_id=workspace_id,
        )

        data_ai_search_google_input.additional_properties = d
        return data_ai_search_google_input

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
