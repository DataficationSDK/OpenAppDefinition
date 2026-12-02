/**
 * A small app in Arabic for the right-to-left browser tests: a section of
 * figures (negative amounts, a percent, a slider below zero), fields, a button
 * with a directional icon, a table of names in Arabic and in English with a
 * pager, and eleven more sections, so a narrow bar has more than it shows.
 * `RTL_ASKING` is the same app asking for one permission, for the sheet.
 * Both declare Arabic as their language, which is what lays them out right
 * to left; `RTL_PLAIN` is the first one declaring no language.
 */
export const RTL_SUBJECT = {
  "$schema": "https://openappdefinition.org/schema/0.2/definition.schema.json",
  "oad": "0.2",
  "id": "com.example.rtl-subject",
  "version": "1.0.0",
  "meta": {
    "name": "لوحة الحسابات (Ledger v2)",
    "description": "تعرض الحسابات وأرقامها.",
    "license": "Apache-2.0",
    "icon": "chart"
  },
  "localization": {
    "default": "ar"
  },
  "uses": {
    "catalogs": {
      "core": {
        "id": "org.openappdefinition.core",
        "version": "^0.2.0"
      }
    }
  },
  "types": {
    "Row": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string"
        },
        "name": {
          "type": "string"
        },
        "amount": {
          "type": "number"
        },
        "change": {
          "type": "number"
        },
        "count": {
          "type": "number"
        }
      },
      "required": [
        "id",
        "name",
        "amount",
        "change",
        "count"
      ],
      "additionalProperties": false
    }
  },
  "state": {
    "rows": {
      "type": "Row[]",
      "description": "The rows of the table.",
      "initial": [
        {
          "id": "r0",
          "name": "Amara Okafor",
          "amount": -1250,
          "change": -0.12,
          "count": -1250
        },
        {
          "id": "r1",
          "name": "سارة حداد",
          "amount": 310.5,
          "change": 0.04,
          "count": 12
        },
        {
          "id": "r2",
          "name": "Ben Carter",
          "amount": -40.5,
          "change": -0.3,
          "count": -3
        },
        {
          "id": "r3",
          "name": "يوسف الخطيب",
          "amount": 1200,
          "change": 0.5,
          "count": 7
        },
        {
          "id": "r4",
          "name": "Lina Park",
          "amount": 99,
          "change": 0,
          "count": 1
        },
        {
          "id": "r5",
          "name": "مريم سالم",
          "amount": -5,
          "change": -0.01,
          "count": -5
        },
        {
          "id": "r6",
          "name": "Omar Haddad",
          "amount": 15,
          "change": 0.2,
          "count": 2
        }
      ]
    }
  },
  "surfaces": {
    "visual": {
      "start": "figures",
      "navigation": [
        {
          "view": "figures",
          "label": "الأرقام والجدول",
          "icon": "chart"
        },
        {
          "view": "s1",
          "label": "المبيعات",
          "icon": "folder"
        },
        {
          "view": "s2",
          "label": "التسويق",
          "icon": "folder"
        },
        {
          "view": "s3",
          "label": "الدعم",
          "icon": "folder"
        },
        {
          "view": "s4",
          "label": "الموارد",
          "icon": "folder"
        },
        {
          "view": "s5",
          "label": "المالية",
          "icon": "folder"
        },
        {
          "view": "s6",
          "label": "العمليات",
          "icon": "folder"
        },
        {
          "view": "s7",
          "label": "المشتريات",
          "icon": "folder"
        },
        {
          "view": "s8",
          "label": "الجودة",
          "icon": "folder"
        },
        {
          "view": "s9",
          "label": "التدريب",
          "icon": "folder"
        },
        {
          "view": "s10",
          "label": "الأمن",
          "icon": "folder"
        },
        {
          "view": "s11",
          "label": "الشراكات",
          "icon": "folder"
        }
      ],
      "views": {
        "s1": {
          "title": "المبيعات",
          "body": {
            "control": "core:text",
            "props": {
              "value": "صفحة المبيعات"
            }
          }
        },
        "s2": {
          "title": "التسويق",
          "body": {
            "control": "core:text",
            "props": {
              "value": "صفحة التسويق"
            }
          }
        },
        "s3": {
          "title": "الدعم",
          "body": {
            "control": "core:text",
            "props": {
              "value": "صفحة الدعم"
            }
          }
        },
        "s4": {
          "title": "الموارد",
          "body": {
            "control": "core:text",
            "props": {
              "value": "صفحة الموارد"
            }
          }
        },
        "s5": {
          "title": "المالية",
          "body": {
            "control": "core:text",
            "props": {
              "value": "صفحة المالية"
            }
          }
        },
        "s6": {
          "title": "العمليات",
          "body": {
            "control": "core:text",
            "props": {
              "value": "صفحة العمليات"
            }
          }
        },
        "s7": {
          "title": "المشتريات",
          "body": {
            "control": "core:text",
            "props": {
              "value": "صفحة المشتريات"
            }
          }
        },
        "s8": {
          "title": "الجودة",
          "body": {
            "control": "core:text",
            "props": {
              "value": "صفحة الجودة"
            }
          }
        },
        "s9": {
          "title": "التدريب",
          "body": {
            "control": "core:text",
            "props": {
              "value": "صفحة التدريب"
            }
          }
        },
        "s10": {
          "title": "الأمن",
          "body": {
            "control": "core:text",
            "props": {
              "value": "صفحة الأمن"
            }
          }
        },
        "s11": {
          "title": "الشراكات",
          "body": {
            "control": "core:text",
            "props": {
              "value": "صفحة الشراكات"
            }
          }
        },
        "figures": {
          "title": "الأرقام والجدول",
          "state": {
            "name": {
              "type": "string?",
              "description": "A name being typed."
            },
            "mail": {
              "type": "string?",
              "description": "An email address being typed."
            },
            "level": {
              "type": "number",
              "description": "The slider's value.",
              "initial": -12
            }
          },
          "body": {
            "control": "core:stack",
            "props": {
              "gap": "large"
            },
            "children": [
              {
                "control": "core:grid",
                "props": {
                  "columns": 3
                },
                "children": [
                  {
                    "control": "core:stat",
                    "props": {
                      "label": "الرصيد",
                      "value": -1250
                    }
                  },
                  {
                    "control": "core:stat",
                    "props": {
                      "label": "التغير",
                      "value": -0.12,
                      "format": "percent"
                    }
                  },
                  {
                    "control": "core:stat",
                    "props": {
                      "label": "المصروف",
                      "value": -40.5,
                      "format": "currency",
                      "currency": "USD"
                    }
                  }
                ]
              },
              {
                "control": "core:slider",
                "props": {
                  "label": "المستوى",
                  "min": -50,
                  "max": 50,
                  "step": 1
                },
                "bind": {
                  "value": "view.level"
                }
              },
              {
                "control": "core:textInput",
                "props": {
                  "label": "الاسم"
                },
                "bind": {
                  "value": "view.name"
                }
              },
              {
                "control": "core:textInput",
                "props": {
                  "label": "البريد",
                  "kind": "email"
                },
                "bind": {
                  "value": "view.mail"
                }
              },
              {
                "control": "core:button",
                "props": {
                  "label": "رجوع",
                  "icon": "back"
                }
              },
              {
                "control": "core:table",
                "props": {
                  "label": "الحسابات",
                  "items": "=state.rows",
                  "pageSize": 5,
                  "columns": [
                    {
                      "field": "name",
                      "label": "الاسم"
                    },
                    {
                      "field": "amount",
                      "label": "المبلغ",
                      "format": "currency",
                      "currency": "USD"
                    },
                    {
                      "field": "change",
                      "label": "التغير",
                      "format": "percent"
                    },
                    {
                      "field": "count",
                      "label": "العدد"
                    }
                  ]
                }
              }
            ]
          }
        }
      }
    }
  }
};

export const RTL_ASKING = {
  "$schema": "https://openappdefinition.org/schema/0.2/definition.schema.json",
  "oad": "0.2",
  "id": "com.example.rtl-asking",
  "version": "1.0.0",
  "meta": {
    "name": "لوحة الحسابات (Ledger v2)",
    "description": "تعرض الحسابات وأرقامها.",
    "license": "Apache-2.0",
    "icon": "chart"
  },
  "localization": {
    "default": "ar"
  },
  "uses": {
    "catalogs": {
      "core": {
        "id": "org.openappdefinition.core",
        "version": "^0.2.0"
      }
    }
  },
  "types": {
    "Row": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string"
        },
        "name": {
          "type": "string"
        },
        "amount": {
          "type": "number"
        },
        "change": {
          "type": "number"
        },
        "count": {
          "type": "number"
        }
      },
      "required": [
        "id",
        "name",
        "amount",
        "change",
        "count"
      ],
      "additionalProperties": false
    }
  },
  "state": {
    "rows": {
      "type": "Row[]",
      "description": "The rows of the table.",
      "initial": [
        {
          "id": "r0",
          "name": "Amara Okafor",
          "amount": -1250,
          "change": -0.12,
          "count": -1250
        },
        {
          "id": "r1",
          "name": "سارة حداد",
          "amount": 310.5,
          "change": 0.04,
          "count": 12
        },
        {
          "id": "r2",
          "name": "Ben Carter",
          "amount": -40.5,
          "change": -0.3,
          "count": -3
        },
        {
          "id": "r3",
          "name": "يوسف الخطيب",
          "amount": 1200,
          "change": 0.5,
          "count": 7
        },
        {
          "id": "r4",
          "name": "Lina Park",
          "amount": 99,
          "change": 0,
          "count": 1
        },
        {
          "id": "r5",
          "name": "مريم سالم",
          "amount": -5,
          "change": -0.01,
          "count": -5
        },
        {
          "id": "r6",
          "name": "Omar Haddad",
          "amount": 15,
          "change": 0.2,
          "count": 2
        }
      ]
    }
  },
  "surfaces": {
    "visual": {
      "start": "figures",
      "navigation": [
        {
          "view": "figures",
          "label": "الأرقام والجدول",
          "icon": "chart"
        },
        {
          "view": "s1",
          "label": "المبيعات",
          "icon": "folder"
        },
        {
          "view": "s2",
          "label": "التسويق",
          "icon": "folder"
        },
        {
          "view": "s3",
          "label": "الدعم",
          "icon": "folder"
        },
        {
          "view": "s4",
          "label": "الموارد",
          "icon": "folder"
        },
        {
          "view": "s5",
          "label": "المالية",
          "icon": "folder"
        },
        {
          "view": "s6",
          "label": "العمليات",
          "icon": "folder"
        },
        {
          "view": "s7",
          "label": "المشتريات",
          "icon": "folder"
        },
        {
          "view": "s8",
          "label": "الجودة",
          "icon": "folder"
        },
        {
          "view": "s9",
          "label": "التدريب",
          "icon": "folder"
        },
        {
          "view": "s10",
          "label": "الأمن",
          "icon": "folder"
        },
        {
          "view": "s11",
          "label": "الشراكات",
          "icon": "folder"
        }
      ],
      "views": {
        "s1": {
          "title": "المبيعات",
          "body": {
            "control": "core:text",
            "props": {
              "value": "صفحة المبيعات"
            }
          }
        },
        "s2": {
          "title": "التسويق",
          "body": {
            "control": "core:text",
            "props": {
              "value": "صفحة التسويق"
            }
          }
        },
        "s3": {
          "title": "الدعم",
          "body": {
            "control": "core:text",
            "props": {
              "value": "صفحة الدعم"
            }
          }
        },
        "s4": {
          "title": "الموارد",
          "body": {
            "control": "core:text",
            "props": {
              "value": "صفحة الموارد"
            }
          }
        },
        "s5": {
          "title": "المالية",
          "body": {
            "control": "core:text",
            "props": {
              "value": "صفحة المالية"
            }
          }
        },
        "s6": {
          "title": "العمليات",
          "body": {
            "control": "core:text",
            "props": {
              "value": "صفحة العمليات"
            }
          }
        },
        "s7": {
          "title": "المشتريات",
          "body": {
            "control": "core:text",
            "props": {
              "value": "صفحة المشتريات"
            }
          }
        },
        "s8": {
          "title": "الجودة",
          "body": {
            "control": "core:text",
            "props": {
              "value": "صفحة الجودة"
            }
          }
        },
        "s9": {
          "title": "التدريب",
          "body": {
            "control": "core:text",
            "props": {
              "value": "صفحة التدريب"
            }
          }
        },
        "s10": {
          "title": "الأمن",
          "body": {
            "control": "core:text",
            "props": {
              "value": "صفحة الأمن"
            }
          }
        },
        "s11": {
          "title": "الشراكات",
          "body": {
            "control": "core:text",
            "props": {
              "value": "صفحة الشراكات"
            }
          }
        },
        "figures": {
          "title": "الأرقام والجدول",
          "state": {
            "name": {
              "type": "string?",
              "description": "A name being typed."
            },
            "mail": {
              "type": "string?",
              "description": "An email address being typed."
            },
            "level": {
              "type": "number",
              "description": "The slider's value.",
              "initial": -12
            }
          },
          "body": {
            "control": "core:stack",
            "props": {
              "gap": "large"
            },
            "children": [
              {
                "control": "core:grid",
                "props": {
                  "columns": 3
                },
                "children": [
                  {
                    "control": "core:stat",
                    "props": {
                      "label": "الرصيد",
                      "value": -1250
                    }
                  },
                  {
                    "control": "core:stat",
                    "props": {
                      "label": "التغير",
                      "value": -0.12,
                      "format": "percent"
                    }
                  },
                  {
                    "control": "core:stat",
                    "props": {
                      "label": "المصروف",
                      "value": -40.5,
                      "format": "currency",
                      "currency": "USD"
                    }
                  }
                ]
              },
              {
                "control": "core:slider",
                "props": {
                  "label": "المستوى",
                  "min": -50,
                  "max": 50,
                  "step": 1
                },
                "bind": {
                  "value": "view.level"
                }
              },
              {
                "control": "core:textInput",
                "props": {
                  "label": "الاسم"
                },
                "bind": {
                  "value": "view.name"
                }
              },
              {
                "control": "core:textInput",
                "props": {
                  "label": "البريد",
                  "kind": "email"
                },
                "bind": {
                  "value": "view.mail"
                }
              },
              {
                "control": "core:button",
                "props": {
                  "label": "رجوع",
                  "icon": "back"
                }
              },
              {
                "control": "core:table",
                "props": {
                  "label": "الحسابات",
                  "items": "=state.rows",
                  "pageSize": 5,
                  "columns": [
                    {
                      "field": "name",
                      "label": "الاسم"
                    },
                    {
                      "field": "amount",
                      "label": "المبلغ",
                      "format": "currency",
                      "currency": "USD"
                    },
                    {
                      "field": "change",
                      "label": "التغير",
                      "format": "percent"
                    },
                    {
                      "field": "count",
                      "label": "العدد"
                    }
                  ]
                }
              }
            ]
          }
        }
      }
    }
  },
  "capabilities": {
    "records": {
      "contract": "core:records",
      "description": "سجلات الحسابات لدى الفريق (Ledger). التطبيق يقرأها فقط.",
      "config": {
        "collection": "ledger"
      }
    }
  },
  "grants": {
    "readLedger": {
      "capability": "records",
      "scopes": [
        "records.read"
      ],
      "reason": "قراءة سجلات الحسابات لعرضها في الجدول. لا يغيّر التطبيق أي سجل (حتى 600 طلب في الساعة).",
      "rate": {
        "count": 600,
        "per": "PT1H"
      }
    }
  }
};

/** The same app declaring no language: it is drawn left to right, and no direction or language is set on it. */
export const RTL_PLAIN = (() => {
  const { localization: _none, ...rest } = RTL_SUBJECT;
  return rest;
})();
