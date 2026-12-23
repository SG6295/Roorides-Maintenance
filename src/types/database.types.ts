export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.5"
  }
  public: {
    Tables: {
      advance_ledger_adjustments: {
        Row: {
          amount: number | null
          as_of: string
          company: string
          confirmed_against: string
          confirmed_balance: number
          created_at: string
          created_by: string | null
          id: string
          person: string
          reason: string
          reverse_reason: string | null
          reversed_at: string | null
          reversed_by: string | null
          status: string
          system_balance: number
        }
        ComputedFields: never
        Insert: {
          amount?: never
          as_of: string
          company?: string
          confirmed_against: string
          confirmed_balance: number
          created_at?: string
          created_by?: string | null
          id?: string
          person: string
          reason: string
          reverse_reason?: string | null
          reversed_at?: string | null
          reversed_by?: string | null
          status?: string
          system_balance: number
        }
        Update: {
          amount?: never
          as_of?: string
          company?: string
          confirmed_against?: string
          confirmed_balance?: number
          created_at?: string
          created_by?: string | null
          id?: string
          person?: string
          reason?: string
          reverse_reason?: string | null
          reversed_at?: string | null
          reversed_by?: string | null
          status?: string
          system_balance?: number
        }
        Relationships: [
          {
            foreignKeyName: "advance_ledger_adjustments_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "advance_ledger_adjustments_reversed_by_fkey"
            columns: ["reversed_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      advance_repayment_links: {
        Row: {
          adjustment_id: string | null
          advance_id: string | null
          amount: number
          created_at: string
          id: string
          invoice_id: string | null
          repayment_id: string
        }
        ComputedFields: never
        Insert: {
          adjustment_id?: string | null
          advance_id?: string | null
          amount: number
          created_at?: string
          id?: string
          invoice_id?: string | null
          repayment_id: string
        }
        Update: {
          adjustment_id?: string | null
          advance_id?: string | null
          amount?: number
          created_at?: string
          id?: string
          invoice_id?: string | null
          repayment_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "advance_repayment_links_adjustment_id_fkey"
            columns: ["adjustment_id"]
            isOneToOne: false
            referencedRelation: "advance_ledger_adjustments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "advance_repayment_links_advance_id_fkey"
            columns: ["advance_id"]
            isOneToOne: false
            referencedRelation: "advance_repayments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "advance_repayment_links_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "outsource_invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "advance_repayment_links_repayment_id_fkey"
            columns: ["repayment_id"]
            isOneToOne: false
            referencedRelation: "advance_repayments"
            referencedColumns: ["id"]
          },
        ]
      }
      advance_repayments: {
        Row: {
          amount: number
          bank: string | null
          cancel_reason: string | null
          cancelled_at: string | null
          cancelled_by: string | null
          company: string
          created_at: string
          id: string
          is_advance: boolean
          paid_on: string
          payment_method: string | null
          person: string
          recorded_by: string | null
          status: string
          utr: string | null
        }
        ComputedFields: never
        Insert: {
          amount: number
          bank?: string | null
          cancel_reason?: string | null
          cancelled_at?: string | null
          cancelled_by?: string | null
          company?: string
          created_at?: string
          id?: string
          is_advance?: boolean
          paid_on: string
          payment_method?: string | null
          person: string
          recorded_by?: string | null
          status?: string
          utr?: string | null
        }
        Update: {
          amount?: number
          bank?: string | null
          cancel_reason?: string | null
          cancelled_at?: string | null
          cancelled_by?: string | null
          company?: string
          created_at?: string
          id?: string
          is_advance?: boolean
          paid_on?: string
          payment_method?: string | null
          person?: string
          recorded_by?: string | null
          status?: string
          utr?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "advance_repayments_cancelled_by_fkey"
            columns: ["cancelled_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "advance_repayments_recorded_by_fkey"
            columns: ["recorded_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      audit_logs: {
        Row: {
          action: string
          changed_fields: string[] | null
          id: string
          new_data: Json | null
          old_data: Json | null
          performed_at: string | null
          performed_by: string | null
          record_id: string
          table_name: string
        }
        ComputedFields: never
        Insert: {
          action: string
          changed_fields?: string[] | null
          id?: string
          new_data?: Json | null
          old_data?: Json | null
          performed_at?: string | null
          performed_by?: string | null
          record_id: string
          table_name: string
        }
        Update: {
          action?: string
          changed_fields?: string[] | null
          id?: string
          new_data?: Json | null
          old_data?: Json | null
          performed_at?: string | null
          performed_by?: string | null
          record_id?: string
          table_name?: string
        }
        Relationships: [
          {
            foreignKeyName: "audit_logs_performed_by_fkey"
            columns: ["performed_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      batch_service_vehicles: {
        Row: {
          amount: number
          batch_service_id: string
          created_at: string
          id: string
          issue_category: Database["public"]["Enums"]["issue_category"] | null
          job_card_id: string | null
          location_id: string | null
          odometer: number | null
          quantity: number | null
          rate: number | null
          severity: Database["public"]["Enums"]["issue_severity"] | null
          site: string | null
          vehicle_number: string
          work_type: string | null
          work_type_other: string | null
          batch_row_category:
            | Database["public"]["Enums"]["issue_category"]
            | null
        }
        ComputedFields: "batch_row_category"
        Insert: {
          amount: number
          batch_service_id: string
          created_at?: string
          id?: string
          issue_category?: Database["public"]["Enums"]["issue_category"] | null
          job_card_id?: string | null
          location_id?: string | null
          odometer?: number | null
          quantity?: number | null
          rate?: number | null
          severity?: Database["public"]["Enums"]["issue_severity"] | null
          site?: string | null
          vehicle_number: string
          work_type?: string | null
          work_type_other?: string | null
        }
        Update: {
          amount?: number
          batch_service_id?: string
          created_at?: string
          id?: string
          issue_category?: Database["public"]["Enums"]["issue_category"] | null
          job_card_id?: string | null
          location_id?: string | null
          odometer?: number | null
          quantity?: number | null
          rate?: number | null
          severity?: Database["public"]["Enums"]["issue_severity"] | null
          site?: string | null
          vehicle_number?: string
          work_type?: string | null
          work_type_other?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "batch_service_vehicles_batch_service_id_fkey"
            columns: ["batch_service_id"]
            isOneToOne: false
            referencedRelation: "batch_services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "batch_service_vehicles_job_card_id_fkey"
            columns: ["job_card_id"]
            isOneToOne: false
            referencedRelation: "job_cards"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "batch_service_vehicles_location_id_fkey"
            columns: ["location_id"]
            isOneToOne: false
            referencedRelation: "workshop_locations"
            referencedColumns: ["id"]
          },
        ]
      }
      batch_services: {
        Row: {
          activity_time: string | null
          batch_number: number
          billed_to: string
          cancel_reason: string | null
          cancelled_at: string | null
          cancelled_by: string | null
          created_at: string
          created_by: string | null
          id: string
          invoice_url: string
          saved_by: string | null
          status: string
          supplier_id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          activity_time?: string | null
          batch_number?: never
          billed_to?: string
          cancel_reason?: string | null
          cancelled_at?: string | null
          cancelled_by?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          invoice_url: string
          saved_by?: string | null
          status?: string
          supplier_id: string
          updated_at?: string
        }
        Update: {
          activity_time?: string | null
          batch_number?: never
          billed_to?: string
          cancel_reason?: string | null
          cancelled_at?: string | null
          cancelled_by?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          invoice_url?: string
          saved_by?: string | null
          status?: string
          supplier_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "batch_services_supplier_id_fkey"
            columns: ["supplier_id"]
            isOneToOne: false
            referencedRelation: "suppliers"
            referencedColumns: ["id"]
          },
        ]
      }
      company_ledger_adjustments: {
        Row: {
          amount: number | null
          as_of: string
          balance: string
          company: string
          confirmed_against: string
          confirmed_balance: number
          created_at: string
          created_by: string | null
          id: string
          reason: string
          reverse_reason: string | null
          reversed_at: string | null
          reversed_by: string | null
          status: string
          system_balance: number
        }
        ComputedFields: never
        Insert: {
          amount?: never
          as_of: string
          balance: string
          company: string
          confirmed_against?: string
          confirmed_balance: number
          created_at?: string
          created_by?: string | null
          id?: string
          reason: string
          reverse_reason?: string | null
          reversed_at?: string | null
          reversed_by?: string | null
          status?: string
          system_balance: number
        }
        Update: {
          amount?: never
          as_of?: string
          balance?: string
          company?: string
          confirmed_against?: string
          confirmed_balance?: number
          created_at?: string
          created_by?: string | null
          id?: string
          reason?: string
          reverse_reason?: string | null
          reversed_at?: string | null
          reversed_by?: string | null
          status?: string
          system_balance?: number
        }
        Relationships: [
          {
            foreignKeyName: "company_ledger_adjustments_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "company_ledger_adjustments_reversed_by_fkey"
            columns: ["reversed_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      finance_entries: {
        Row: {
          accounting_status: string | null
          activity_date: string
          advance_amount: number | null
          approval_screenshot: string | null
          approved_amount: number | null
          bill_attachment: string | null
          created_at: string | null
          created_by_user_id: string
          id: string
          invoice_number: string | null
          invoice_value: number | null
          job_card_upload: string | null
          job_sheet_id: string | null
          km_reading: number | null
          paid_amount: number | null
          payable_amount: number | null
          payment_date: string | null
          payment_status: string | null
          payment_via: string | null
          site: string | null
          ticket_id: string | null
          transaction_details: string | null
          vehicle_number: string | null
          vendor_contact: string | null
          vendor_name: string | null
          work_description: string
          work_inspected_by: string | null
          work_type: string
        }
        ComputedFields: never
        Insert: {
          accounting_status?: string | null
          activity_date: string
          advance_amount?: number | null
          approval_screenshot?: string | null
          approved_amount?: number | null
          bill_attachment?: string | null
          created_at?: string | null
          created_by_user_id: string
          id?: string
          invoice_number?: string | null
          invoice_value?: number | null
          job_card_upload?: string | null
          job_sheet_id?: string | null
          km_reading?: number | null
          paid_amount?: number | null
          payable_amount?: number | null
          payment_date?: string | null
          payment_status?: string | null
          payment_via?: string | null
          site?: string | null
          ticket_id?: string | null
          transaction_details?: string | null
          vehicle_number?: string | null
          vendor_contact?: string | null
          vendor_name?: string | null
          work_description: string
          work_inspected_by?: string | null
          work_type: string
        }
        Update: {
          accounting_status?: string | null
          activity_date?: string
          advance_amount?: number | null
          approval_screenshot?: string | null
          approved_amount?: number | null
          bill_attachment?: string | null
          created_at?: string | null
          created_by_user_id?: string
          id?: string
          invoice_number?: string | null
          invoice_value?: number | null
          job_card_upload?: string | null
          job_sheet_id?: string | null
          km_reading?: number | null
          paid_amount?: number | null
          payable_amount?: number | null
          payment_date?: string | null
          payment_status?: string | null
          payment_via?: string | null
          site?: string | null
          ticket_id?: string | null
          transaction_details?: string | null
          vehicle_number?: string | null
          vendor_contact?: string | null
          vendor_name?: string | null
          work_description?: string
          work_inspected_by?: string | null
          work_type?: string
        }
        Relationships: [
          {
            foreignKeyName: "finance_entries_created_by_user_id_fkey"
            columns: ["created_by_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "finance_entries_site_fkey"
            columns: ["site"]
            isOneToOne: false
            referencedRelation: "sites"
            referencedColumns: ["name"]
          },
          {
            foreignKeyName: "finance_entries_ticket_id_fkey"
            columns: ["ticket_id"]
            isOneToOne: false
            referencedRelation: "tickets"
            referencedColumns: ["id"]
          },
        ]
      }
      holidays: {
        Row: {
          created_at: string | null
          date: string
          description: string | null
          id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string | null
          date: string
          description?: string | null
          id?: string
        }
        Update: {
          created_at?: string | null
          date?: string
          description?: string | null
          id?: string
        }
        Relationships: []
      }
      issue_labour: {
        Row: {
          created_at: string
          created_by: string | null
          hours: number
          id: string
          issue_id: string
          technician_id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          created_by?: string | null
          hours: number
          id?: string
          issue_id: string
          technician_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          hours?: number
          id?: string
          issue_id?: string
          technician_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "issue_labour_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "issue_labour_issue_id_fkey"
            columns: ["issue_id"]
            isOneToOne: false
            referencedRelation: "issues"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "issue_labour_technician_id_fkey"
            columns: ["technician_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      issue_parts: {
        Row: {
          added_at: string | null
          added_by: string | null
          id: string
          invoice_line_id: string | null
          issue_id: string
          outsource_part_disposition:
            | Database["public"]["Enums"]["outsource_part_disposition"]
            | null
          outsource_vendor_credit_amount: number | null
          part_id: string
          quantity_used: number
          stock_draws: NonNullable<Json>
          spare_cost: number | null
          spare_transfer: Json | null
        }
        ComputedFields: "spare_cost" | "spare_transfer"
        Insert: {
          added_at?: string | null
          added_by?: string | null
          id?: string
          invoice_line_id?: string | null
          issue_id: string
          outsource_part_disposition?:
            | Database["public"]["Enums"]["outsource_part_disposition"]
            | null
          outsource_vendor_credit_amount?: number | null
          part_id: string
          quantity_used: number
          stock_draws?: NonNullable<Json>
        }
        Update: {
          added_at?: string | null
          added_by?: string | null
          id?: string
          invoice_line_id?: string | null
          issue_id?: string
          outsource_part_disposition?:
            | Database["public"]["Enums"]["outsource_part_disposition"]
            | null
          outsource_vendor_credit_amount?: number | null
          part_id?: string
          quantity_used?: number
          stock_draws?: NonNullable<Json>
        }
        Relationships: [
          {
            foreignKeyName: "issue_parts_added_by_fkey"
            columns: ["added_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "issue_parts_issue_id_fkey"
            columns: ["issue_id"]
            isOneToOne: false
            referencedRelation: "issues"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "issue_parts_part_id_fkey"
            columns: ["part_id"]
            isOneToOne: false
            referencedRelation: "parts"
            referencedColumns: ["id"]
          },
        ]
      }
      issues: {
        Row: {
          category: Database["public"]["Enums"]["issue_category"]
          completed_at: string | null
          completed_on: string | null
          created_at: string | null
          description: string
          id: string
          issue_number: string | null
          job_card_id: string | null
          labour_hours: number | null
          rated_at: string | null
          rated_by: string | null
          rated_by_name: string | null
          rating: Database["public"]["Enums"]["rating_enum"] | null
          rating_remarks: string | null
          severity: Database["public"]["Enums"]["issue_severity"] | null
          sla_days: number | null
          sla_end_date: string | null
          sla_status: Database["public"]["Enums"]["sla_status_enum"] | null
          sla_version_id: string | null
          source_batch_line_id: string | null
          status: Database["public"]["Enums"]["issue_status"] | null
          ticket_id: string
        }
        ComputedFields: never
        Insert: {
          category: Database["public"]["Enums"]["issue_category"]
          completed_at?: string | null
          completed_on?: string | null
          created_at?: string | null
          description: string
          id?: string
          issue_number?: string | null
          job_card_id?: string | null
          labour_hours?: number | null
          rated_at?: string | null
          rated_by?: string | null
          rated_by_name?: string | null
          rating?: Database["public"]["Enums"]["rating_enum"] | null
          rating_remarks?: string | null
          severity?: Database["public"]["Enums"]["issue_severity"] | null
          sla_days?: number | null
          sla_end_date?: string | null
          sla_status?: Database["public"]["Enums"]["sla_status_enum"] | null
          sla_version_id?: string | null
          source_batch_line_id?: string | null
          status?: Database["public"]["Enums"]["issue_status"] | null
          ticket_id: string
        }
        Update: {
          category?: Database["public"]["Enums"]["issue_category"]
          completed_at?: string | null
          completed_on?: string | null
          created_at?: string | null
          description?: string
          id?: string
          issue_number?: string | null
          job_card_id?: string | null
          labour_hours?: number | null
          rated_at?: string | null
          rated_by?: string | null
          rated_by_name?: string | null
          rating?: Database["public"]["Enums"]["rating_enum"] | null
          rating_remarks?: string | null
          severity?: Database["public"]["Enums"]["issue_severity"] | null
          sla_days?: number | null
          sla_end_date?: string | null
          sla_status?: Database["public"]["Enums"]["sla_status_enum"] | null
          sla_version_id?: string | null
          source_batch_line_id?: string | null
          status?: Database["public"]["Enums"]["issue_status"] | null
          ticket_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "issues_job_card_id_fkey"
            columns: ["job_card_id"]
            isOneToOne: false
            referencedRelation: "job_cards"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "issues_sla_version_id_fkey"
            columns: ["sla_version_id"]
            isOneToOne: false
            referencedRelation: "sla_versions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "issues_ticket_id_fkey"
            columns: ["ticket_id"]
            isOneToOne: false
            referencedRelation: "tickets"
            referencedColumns: ["id"]
          },
        ]
      }
      job_cards: {
        Row: {
          assigned_mechanic_id: string | null
          completed_at: string | null
          created_at: string | null
          id: string
          invoice_url: string | null
          job_card_number: number
          location_id: string
          odometer: number | null
          remarks: string | null
          site: string
          source_batch_number: number | null
          source_batch_service_id: string | null
          status: Database["public"]["Enums"]["job_card_status"] | null
          supplier_id: string | null
          type: Database["public"]["Enums"]["work_type_enum"]
          vehicle_number: string
          job_card_scrap_pending: number | null
          job_card_value: number | null
          job_card_value_basis: Json | null
        }
        ComputedFields:
          | "job_card_scrap_pending"
          | "job_card_value"
          | "job_card_value_basis"
        Insert: {
          assigned_mechanic_id?: string | null
          completed_at?: string | null
          created_at?: string | null
          id?: string
          invoice_url?: string | null
          job_card_number?: never
          location_id?: string
          odometer?: number | null
          remarks?: string | null
          site: string
          source_batch_number?: number | null
          source_batch_service_id?: string | null
          status?: Database["public"]["Enums"]["job_card_status"] | null
          supplier_id?: string | null
          type: Database["public"]["Enums"]["work_type_enum"]
          vehicle_number: string
        }
        Update: {
          assigned_mechanic_id?: string | null
          completed_at?: string | null
          created_at?: string | null
          id?: string
          invoice_url?: string | null
          job_card_number?: never
          location_id?: string
          odometer?: number | null
          remarks?: string | null
          site?: string
          source_batch_number?: number | null
          source_batch_service_id?: string | null
          status?: Database["public"]["Enums"]["job_card_status"] | null
          supplier_id?: string | null
          type?: Database["public"]["Enums"]["work_type_enum"]
          vehicle_number?: string
        }
        Relationships: [
          {
            foreignKeyName: "job_cards_assigned_mechanic_id_fkey"
            columns: ["assigned_mechanic_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "job_cards_location_id_fkey"
            columns: ["location_id"]
            isOneToOne: false
            referencedRelation: "workshop_locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "job_cards_source_batch_service_id_fkey"
            columns: ["source_batch_service_id"]
            isOneToOne: false
            referencedRelation: "batch_services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "job_cards_supplier_id_fkey"
            columns: ["supplier_id"]
            isOneToOne: false
            referencedRelation: "suppliers"
            referencedColumns: ["id"]
          },
        ]
      }
      opening_stock_lots: {
        Row: {
          company: string
          created_at: string
          created_by: string | null
          created_by_name: string
          gst_rate: number
          id: string
          note: string | null
          part_id: string
          quantity: number
          source: string
          unit_cost: number | null
          unit_price: number
        }
        ComputedFields: never
        Insert: {
          company?: string
          created_at?: string
          created_by?: string | null
          created_by_name?: string
          gst_rate?: number
          id?: string
          note?: string | null
          part_id: string
          quantity: number
          source?: string
          unit_cost?: never
          unit_price: number
        }
        Update: {
          company?: string
          created_at?: string
          created_by?: string | null
          created_by_name?: string
          gst_rate?: number
          id?: string
          note?: string | null
          part_id?: string
          quantity?: number
          source?: string
          unit_cost?: never
          unit_price?: number
        }
        Relationships: [
          {
            foreignKeyName: "opening_stock_lots_part_id_fkey"
            columns: ["part_id"]
            isOneToOne: false
            referencedRelation: "parts"
            referencedColumns: ["id"]
          },
        ]
      }
      outsource_invoices: {
        Row: {
          accepted_at: string | null
          advance_amount: number | null
          approved_amount: number | null
          batch_service_id: string | null
          bill_amount: number | null
          company: string
          created_at: string
          created_by: string | null
          date_of_activity: string | null
          finance_payment_status: string
          finance_remark: string | null
          gst_breakdown: Json | null
          id: string
          invoice_lines: Json | null
          invoice_no: string | null
          invoice_value: number | null
          job_card_id: string | null
          maintenance_payment_status: string | null
          paid_by: string | null
          payby_date: string | null
          purchase_invoice_id: string | null
          round_off: number
          submitted_on: string | null
          tds_amount: number | null
          tds_applicable: boolean | null
          tds_labour: number | null
          tds_pan: string | null
          tds_rate: number | null
          updated_at: string
          invoice_accept_tds_problem: string | null
          invoice_advance_tds_problem: string | null
          invoice_submitted_day: string | null
          tds_invoice_ref: string | null
        }
        ComputedFields:
          | "invoice_accept_tds_problem"
          | "invoice_advance_tds_problem"
          | "invoice_submitted_day"
          | "tds_invoice_ref"
        Insert: {
          accepted_at?: string | null
          advance_amount?: number | null
          approved_amount?: number | null
          batch_service_id?: string | null
          bill_amount?: number | null
          company?: string
          created_at?: string
          created_by?: string | null
          date_of_activity?: string | null
          finance_payment_status?: string
          finance_remark?: string | null
          gst_breakdown?: Json | null
          id?: string
          invoice_lines?: Json | null
          invoice_no?: string | null
          invoice_value?: number | null
          job_card_id?: string | null
          maintenance_payment_status?: string | null
          paid_by?: string | null
          payby_date?: string | null
          purchase_invoice_id?: string | null
          round_off?: number
          submitted_on?: string | null
          tds_amount?: number | null
          tds_applicable?: boolean | null
          tds_labour?: number | null
          tds_pan?: string | null
          tds_rate?: number | null
          updated_at?: string
        }
        Update: {
          accepted_at?: string | null
          advance_amount?: number | null
          approved_amount?: number | null
          batch_service_id?: string | null
          bill_amount?: number | null
          company?: string
          created_at?: string
          created_by?: string | null
          date_of_activity?: string | null
          finance_payment_status?: string
          finance_remark?: string | null
          gst_breakdown?: Json | null
          id?: string
          invoice_lines?: Json | null
          invoice_no?: string | null
          invoice_value?: number | null
          job_card_id?: string | null
          maintenance_payment_status?: string | null
          paid_by?: string | null
          payby_date?: string | null
          purchase_invoice_id?: string | null
          round_off?: number
          submitted_on?: string | null
          tds_amount?: number | null
          tds_applicable?: boolean | null
          tds_labour?: number | null
          tds_pan?: string | null
          tds_rate?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "outsource_invoices_batch_service_id_fkey"
            columns: ["batch_service_id"]
            isOneToOne: true
            referencedRelation: "batch_services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "outsource_invoices_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "outsource_invoices_job_card_id_fkey"
            columns: ["job_card_id"]
            isOneToOne: true
            referencedRelation: "job_cards"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "outsource_invoices_purchase_invoice_id_fkey"
            columns: ["purchase_invoice_id"]
            isOneToOne: true
            referencedRelation: "purchase_invoices"
            referencedColumns: ["id"]
          },
        ]
      }
      part_picture_events: {
        Row: {
          action: string
          created_at: string
          detail: NonNullable<Json>
          id: string
          part_id: string
          performed_by: string | null
          performed_by_name: string | null
          picture_ids: string[]
          purchase_invoice_id: string | null
          reason: string | null
          where_kind: string
        }
        ComputedFields: never
        Insert: {
          action: string
          created_at?: string
          detail?: NonNullable<Json>
          id?: string
          part_id: string
          performed_by?: string | null
          performed_by_name?: string | null
          picture_ids?: string[]
          purchase_invoice_id?: string | null
          reason?: string | null
          where_kind?: string
        }
        Update: {
          action?: string
          created_at?: string
          detail?: NonNullable<Json>
          id?: string
          part_id?: string
          performed_by?: string | null
          performed_by_name?: string | null
          picture_ids?: string[]
          purchase_invoice_id?: string | null
          reason?: string | null
          where_kind?: string
        }
        Relationships: [
          {
            foreignKeyName: "part_picture_events_part_id_fkey"
            columns: ["part_id"]
            isOneToOne: false
            referencedRelation: "parts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "part_picture_events_purchase_invoice_id_fkey"
            columns: ["purchase_invoice_id"]
            isOneToOne: false
            referencedRelation: "purchase_invoices"
            referencedColumns: ["id"]
          },
        ]
      }
      part_pictures: {
        Row: {
          added_at: string
          added_by: string | null
          added_by_name: string | null
          added_where: string
          caption: string | null
          drive_file_id: string
          drive_url: string
          id: string
          in_use: boolean
          is_main: boolean
          part_id: string
          purchase_invoice_id: string | null
          taken_out_at: string | null
          taken_out_by: string | null
          taken_out_by_name: string | null
          taken_out_reason: string | null
        }
        ComputedFields: never
        Insert: {
          added_at?: string
          added_by?: string | null
          added_by_name?: string | null
          added_where?: string
          caption?: string | null
          drive_file_id: string
          drive_url: string
          id?: string
          in_use?: boolean
          is_main?: boolean
          part_id: string
          purchase_invoice_id?: string | null
          taken_out_at?: string | null
          taken_out_by?: string | null
          taken_out_by_name?: string | null
          taken_out_reason?: string | null
        }
        Update: {
          added_at?: string
          added_by?: string | null
          added_by_name?: string | null
          added_where?: string
          caption?: string | null
          drive_file_id?: string
          drive_url?: string
          id?: string
          in_use?: boolean
          is_main?: boolean
          part_id?: string
          purchase_invoice_id?: string | null
          taken_out_at?: string | null
          taken_out_by?: string | null
          taken_out_by_name?: string | null
          taken_out_reason?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "part_pictures_part_id_fkey"
            columns: ["part_id"]
            isOneToOne: false
            referencedRelation: "parts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "part_pictures_purchase_invoice_id_fkey"
            columns: ["purchase_invoice_id"]
            isOneToOne: false
            referencedRelation: "purchase_invoices"
            referencedColumns: ["id"]
          },
        ]
      }
      part_stock: {
        Row: {
          company: string
          location_id: string
          part_id: string
          quantity: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          company?: string
          location_id: string
          part_id: string
          quantity?: number
          updated_at?: string
        }
        Update: {
          company?: string
          location_id?: string
          part_id?: string
          quantity?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "part_stock_location_id_fkey"
            columns: ["location_id"]
            isOneToOne: false
            referencedRelation: "workshop_locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "part_stock_part_id_fkey"
            columns: ["part_id"]
            isOneToOne: false
            referencedRelation: "parts"
            referencedColumns: ["id"]
          },
        ]
      }
      part_units: {
        Row: {
          counted_whole: boolean
          created_at: string | null
          id: string
          name: string
          sort_order: number | null
        }
        ComputedFields: never
        Insert: {
          counted_whole?: boolean
          created_at?: string | null
          id?: string
          name: string
          sort_order?: number | null
        }
        Update: {
          counted_whole?: boolean
          created_at?: string | null
          id?: string
          name?: string
          sort_order?: number | null
        }
        Relationships: []
      }
      parts: {
        Row: {
          created_at: string | null
          created_via: string
          default_exclude_from_scrap: boolean
          default_exclusion_reason:
            | Database["public"]["Enums"]["scrap_exclusion_reason"]
            | null
          id: string
          name: string
          name_key: string | null
          part_code: number
          part_number: string | null
          quantity_in_stock: number
          unit: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string | null
          created_via?: string
          default_exclude_from_scrap?: boolean
          default_exclusion_reason?:
            | Database["public"]["Enums"]["scrap_exclusion_reason"]
            | null
          id?: string
          name: string
          name_key?: never
          part_code?: never
          part_number?: string | null
          quantity_in_stock?: number
          unit?: string | null
        }
        Update: {
          created_at?: string | null
          created_via?: string
          default_exclude_from_scrap?: boolean
          default_exclusion_reason?:
            | Database["public"]["Enums"]["scrap_exclusion_reason"]
            | null
          id?: string
          name?: string
          name_key?: never
          part_code?: never
          part_number?: string | null
          quantity_in_stock?: number
          unit?: string | null
        }
        Relationships: []
      }
      purchase_invoice_items: {
        Row: {
          discount_amount: number
          gst_rate: number
          id: string
          invoice_id: string
          line_total: number | null
          part_id: string
          quantity: number
          unit_price: number
        }
        ComputedFields: never
        Insert: {
          discount_amount?: number
          gst_rate?: number
          id?: string
          invoice_id: string
          line_total?: never
          part_id: string
          quantity: number
          unit_price: number
        }
        Update: {
          discount_amount?: number
          gst_rate?: number
          id?: string
          invoice_id?: string
          line_total?: never
          part_id?: string
          quantity?: number
          unit_price?: number
        }
        Relationships: [
          {
            foreignKeyName: "purchase_invoice_items_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "purchase_invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "purchase_invoice_items_part_id_fkey"
            columns: ["part_id"]
            isOneToOne: false
            referencedRelation: "parts"
            referencedColumns: ["id"]
          },
        ]
      }
      purchase_invoices: {
        Row: {
          billed_to: string
          created_at: string | null
          created_by: string | null
          id: string
          invoice_date: string
          invoice_file_url: string | null
          invoice_number: string
          kind: string
          location_id: string
          notes: string | null
          purchase_number: number
          supplier_id: string | null
          supplier_name: string
          total_amount: number | null
        }
        ComputedFields: never
        Insert: {
          billed_to?: string
          created_at?: string | null
          created_by?: string | null
          id?: string
          invoice_date: string
          invoice_file_url?: string | null
          invoice_number: string
          kind?: string
          location_id?: string
          notes?: string | null
          purchase_number?: never
          supplier_id?: string | null
          supplier_name: string
          total_amount?: number | null
        }
        Update: {
          billed_to?: string
          created_at?: string | null
          created_by?: string | null
          id?: string
          invoice_date?: string
          invoice_file_url?: string | null
          invoice_number?: string
          kind?: string
          location_id?: string
          notes?: string | null
          purchase_number?: never
          supplier_id?: string | null
          supplier_name?: string
          total_amount?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "purchase_invoices_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "purchase_invoices_location_id_fkey"
            columns: ["location_id"]
            isOneToOne: false
            referencedRelation: "workshop_locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "purchase_invoices_supplier_id_fkey"
            columns: ["supplier_id"]
            isOneToOne: false
            referencedRelation: "suppliers"
            referencedColumns: ["id"]
          },
        ]
      }
      refurbished_part_links: {
        Row: {
          created_at: string
          original_part_id: string
          refurbished_part_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          original_part_id: string
          refurbished_part_id: string
        }
        Update: {
          created_at?: string
          original_part_id?: string
          refurbished_part_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "refurbished_part_links_original_part_id_fkey"
            columns: ["original_part_id"]
            isOneToOne: true
            referencedRelation: "parts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "refurbished_part_links_refurbished_part_id_fkey"
            columns: ["refurbished_part_id"]
            isOneToOne: false
            referencedRelation: "parts"
            referencedColumns: ["id"]
          },
        ]
      }
      scrap_disposal: {
        Row: {
          buyer_contact: string | null
          buyer_name: string
          disposal_date: string
          id: string
          notes: string | null
          payment_mode: Database["public"]["Enums"]["scrap_payment_mode"]
          payment_reference: string | null
          receipt_photos: string[]
          recorded_at: string
          recorded_by: string
          total_value: number
        }
        ComputedFields: never
        Insert: {
          buyer_contact?: string | null
          buyer_name: string
          disposal_date: string
          id?: string
          notes?: string | null
          payment_mode: Database["public"]["Enums"]["scrap_payment_mode"]
          payment_reference?: string | null
          receipt_photos?: string[]
          recorded_at?: string
          recorded_by: string
          total_value: number
        }
        Update: {
          buyer_contact?: string | null
          buyer_name?: string
          disposal_date?: string
          id?: string
          notes?: string | null
          payment_mode?: Database["public"]["Enums"]["scrap_payment_mode"]
          payment_reference?: string | null
          receipt_photos?: string[]
          recorded_at?: string
          recorded_by?: string
          total_value?: number
        }
        Relationships: [
          {
            foreignKeyName: "scrap_disposal_recorded_by_fkey"
            columns: ["recorded_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      scrap_disposal_items: {
        Row: {
          created_at: string
          disposal_id: string
          id: string
          part_name_snapshot: string
          quantity_snapshot: number
          scrap_inventory_id: string
          unit_snapshot: string
          value_allocated: number
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          disposal_id: string
          id?: string
          part_name_snapshot: string
          quantity_snapshot: number
          scrap_inventory_id: string
          unit_snapshot: string
          value_allocated: number
        }
        Update: {
          created_at?: string
          disposal_id?: string
          id?: string
          part_name_snapshot?: string
          quantity_snapshot?: number
          scrap_inventory_id?: string
          unit_snapshot?: string
          value_allocated?: number
        }
        Relationships: [
          {
            foreignKeyName: "scrap_disposal_items_disposal_fkey"
            columns: ["disposal_id"]
            isOneToOne: false
            referencedRelation: "scrap_disposal"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "scrap_disposal_items_scrap_inventory_fkey"
            columns: ["scrap_inventory_id"]
            isOneToOne: false
            referencedRelation: "scrap_inventory"
            referencedColumns: ["id"]
          },
        ]
      }
      scrap_excluded_parts: {
        Row: {
          excluded_at: string
          excluded_by: string
          from_part_default: boolean
          id: string
          notes: string | null
          part_id_snapshot: string | null
          part_name_snapshot: string
          quantity_snapshot: number
          reason: Database["public"]["Enums"]["scrap_exclusion_reason"]
          source_issue_id: string
          source_issue_part_id: string | null
          source_job_card_id: string
          part_code: number | null
        }
        ComputedFields: "part_code"
        Insert: {
          excluded_at?: string
          excluded_by: string
          from_part_default?: boolean
          id?: string
          notes?: string | null
          part_id_snapshot?: string | null
          part_name_snapshot: string
          quantity_snapshot: number
          reason: Database["public"]["Enums"]["scrap_exclusion_reason"]
          source_issue_id: string
          source_issue_part_id?: string | null
          source_job_card_id: string
        }
        Update: {
          excluded_at?: string
          excluded_by?: string
          from_part_default?: boolean
          id?: string
          notes?: string | null
          part_id_snapshot?: string | null
          part_name_snapshot?: string
          quantity_snapshot?: number
          reason?: Database["public"]["Enums"]["scrap_exclusion_reason"]
          source_issue_id?: string
          source_issue_part_id?: string | null
          source_job_card_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "scrap_excluded_parts_excluded_by_fkey"
            columns: ["excluded_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "scrap_excluded_parts_source_issue_fkey"
            columns: ["source_issue_id"]
            isOneToOne: false
            referencedRelation: "issues"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "scrap_excluded_parts_source_issue_part_fkey"
            columns: ["source_issue_part_id"]
            isOneToOne: false
            referencedRelation: "issue_parts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "scrap_excluded_parts_source_job_card_fkey"
            columns: ["source_job_card_id"]
            isOneToOne: false
            referencedRelation: "job_cards"
            referencedColumns: ["id"]
          },
        ]
      }
      scrap_inventory: {
        Row: {
          company: string
          created_at: string
          created_by: string
          current_location: string | null
          description: string | null
          estimated_value: number | null
          id: string
          location_id: string
          notes: string | null
          outsource_part_disposition_snapshot:
            | Database["public"]["Enums"]["outsource_part_disposition"]
            | null
          outsource_vendor_credit_amount_snapshot: number | null
          part_id_snapshot: string | null
          part_name_snapshot: string
          part_number_snapshot: string | null
          photos: string[]
          quantity_snapshot: number
          received_at: string | null
          received_by: string | null
          source_audit_reason_id: string | null
          source_issue_id: string | null
          source_issue_part_id: string | null
          source_job_card_id: string | null
          source_ticket_id: string | null
          source_vehicle_number: string | null
          status: Database["public"]["Enums"]["scrap_item_status"]
          unit_snapshot: string
          updated_at: string
          updated_by: string | null
          part_code: number | null
          transfer_unit_cost: number | null
        }
        ComputedFields: "part_code" | "transfer_unit_cost"
        Insert: {
          company?: string
          created_at?: string
          created_by: string
          current_location?: string | null
          description?: string | null
          estimated_value?: number | null
          id?: string
          location_id?: string
          notes?: string | null
          outsource_part_disposition_snapshot?:
            | Database["public"]["Enums"]["outsource_part_disposition"]
            | null
          outsource_vendor_credit_amount_snapshot?: number | null
          part_id_snapshot?: string | null
          part_name_snapshot: string
          part_number_snapshot?: string | null
          photos?: string[]
          quantity_snapshot: number
          received_at?: string | null
          received_by?: string | null
          source_audit_reason_id?: string | null
          source_issue_id?: string | null
          source_issue_part_id?: string | null
          source_job_card_id?: string | null
          source_ticket_id?: string | null
          source_vehicle_number?: string | null
          status?: Database["public"]["Enums"]["scrap_item_status"]
          unit_snapshot: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          company?: string
          created_at?: string
          created_by?: string
          current_location?: string | null
          description?: string | null
          estimated_value?: number | null
          id?: string
          location_id?: string
          notes?: string | null
          outsource_part_disposition_snapshot?:
            | Database["public"]["Enums"]["outsource_part_disposition"]
            | null
          outsource_vendor_credit_amount_snapshot?: number | null
          part_id_snapshot?: string | null
          part_name_snapshot?: string
          part_number_snapshot?: string | null
          photos?: string[]
          quantity_snapshot?: number
          received_at?: string | null
          received_by?: string | null
          source_audit_reason_id?: string | null
          source_issue_id?: string | null
          source_issue_part_id?: string | null
          source_job_card_id?: string | null
          source_ticket_id?: string | null
          source_vehicle_number?: string | null
          status?: Database["public"]["Enums"]["scrap_item_status"]
          unit_snapshot?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "scrap_inventory_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "scrap_inventory_location_id_fkey"
            columns: ["location_id"]
            isOneToOne: false
            referencedRelation: "workshop_locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "scrap_inventory_received_by_fkey"
            columns: ["received_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "scrap_inventory_source_audit_reason_id_fkey"
            columns: ["source_audit_reason_id"]
            isOneToOne: false
            referencedRelation: "stock_audit_item_reasons"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "scrap_inventory_source_issue_fkey"
            columns: ["source_issue_id"]
            isOneToOne: false
            referencedRelation: "issues"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "scrap_inventory_source_issue_part_fkey"
            columns: ["source_issue_part_id"]
            isOneToOne: false
            referencedRelation: "issue_parts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "scrap_inventory_source_job_card_fkey"
            columns: ["source_job_card_id"]
            isOneToOne: false
            referencedRelation: "job_cards"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "scrap_inventory_source_ticket_fkey"
            columns: ["source_ticket_id"]
            isOneToOne: false
            referencedRelation: "tickets"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "scrap_inventory_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      scrap_refurbishments: {
        Row: {
          comment: string | null
          created_at: string
          created_by: string | null
          id: string
          original_part_id: string
          purchase_invoice_item_id: string
          quantity: number
          refurbished_part_id: string
          scrap_inventory_id: string | null
        }
        ComputedFields: never
        Insert: {
          comment?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          original_part_id: string
          purchase_invoice_item_id: string
          quantity: number
          refurbished_part_id: string
          scrap_inventory_id?: string | null
        }
        Update: {
          comment?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          original_part_id?: string
          purchase_invoice_item_id?: string
          quantity?: number
          refurbished_part_id?: string
          scrap_inventory_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "scrap_refurbishments_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "scrap_refurbishments_original_part_id_fkey"
            columns: ["original_part_id"]
            isOneToOne: false
            referencedRelation: "parts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "scrap_refurbishments_purchase_invoice_item_id_fkey"
            columns: ["purchase_invoice_item_id"]
            isOneToOne: false
            referencedRelation: "purchase_invoice_items"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "scrap_refurbishments_refurbished_part_id_fkey"
            columns: ["refurbished_part_id"]
            isOneToOne: false
            referencedRelation: "parts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "scrap_refurbishments_scrap_inventory_id_fkey"
            columns: ["scrap_inventory_id"]
            isOneToOne: false
            referencedRelation: "scrap_inventory"
            referencedColumns: ["id"]
          },
        ]
      }
      scrap_transfers: {
        Row: {
          amount: number
          from_company: string
          gst: number
          gst_rate: number
          id: string
          limit_amount: number
          part_id: string
          part_name: string
          posted_at: string
          posted_by: string | null
          posted_by_name: string | null
          purchase_invoice_id: string
          purchase_number: number | null
          quantity: number
          scrap_inventory_id: string | null
          scrap_refurbishment_id: string
          to_company: string
          unit: string | null
          part_code: number | null
        }
        ComputedFields: "part_code"
        Insert: {
          amount: number
          from_company: string
          gst?: number
          gst_rate?: number
          id?: string
          limit_amount: number
          part_id: string
          part_name: string
          posted_at?: string
          posted_by?: string | null
          posted_by_name?: string | null
          purchase_invoice_id: string
          purchase_number?: number | null
          quantity: number
          scrap_inventory_id?: string | null
          scrap_refurbishment_id: string
          to_company: string
          unit?: string | null
        }
        Update: {
          amount?: number
          from_company?: string
          gst?: number
          gst_rate?: number
          id?: string
          limit_amount?: number
          part_id?: string
          part_name?: string
          posted_at?: string
          posted_by?: string | null
          posted_by_name?: string | null
          purchase_invoice_id?: string
          purchase_number?: number | null
          quantity?: number
          scrap_inventory_id?: string | null
          scrap_refurbishment_id?: string
          to_company?: string
          unit?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "scrap_transfers_purchase_invoice_id_fkey"
            columns: ["purchase_invoice_id"]
            isOneToOne: false
            referencedRelation: "purchase_invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "scrap_transfers_scrap_inventory_id_fkey"
            columns: ["scrap_inventory_id"]
            isOneToOne: false
            referencedRelation: "scrap_inventory"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "scrap_transfers_scrap_refurbishment_id_fkey"
            columns: ["scrap_refurbishment_id"]
            isOneToOne: true
            referencedRelation: "scrap_refurbishments"
            referencedColumns: ["id"]
          },
        ]
      }
      scrap_writeoff: {
        Row: {
          description: string
          evidence_photos: string[]
          id: string
          notes: string | null
          reason: Database["public"]["Enums"]["scrap_writeoff_reason"]
          recorded_at: string
          recorded_by: string
          writeoff_date: string
        }
        ComputedFields: never
        Insert: {
          description: string
          evidence_photos?: string[]
          id?: string
          notes?: string | null
          reason: Database["public"]["Enums"]["scrap_writeoff_reason"]
          recorded_at?: string
          recorded_by: string
          writeoff_date: string
        }
        Update: {
          description?: string
          evidence_photos?: string[]
          id?: string
          notes?: string | null
          reason?: Database["public"]["Enums"]["scrap_writeoff_reason"]
          recorded_at?: string
          recorded_by?: string
          writeoff_date?: string
        }
        Relationships: [
          {
            foreignKeyName: "scrap_writeoff_recorded_by_fkey"
            columns: ["recorded_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      scrap_writeoff_items: {
        Row: {
          created_at: string
          id: string
          part_name_snapshot: string
          quantity_snapshot: number
          scrap_inventory_id: string
          unit_snapshot: string
          writeoff_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          part_name_snapshot: string
          quantity_snapshot: number
          scrap_inventory_id: string
          unit_snapshot: string
          writeoff_id: string
        }
        Update: {
          created_at?: string
          id?: string
          part_name_snapshot?: string
          quantity_snapshot?: number
          scrap_inventory_id?: string
          unit_snapshot?: string
          writeoff_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "scrap_writeoff_items_scrap_inventory_fkey"
            columns: ["scrap_inventory_id"]
            isOneToOne: false
            referencedRelation: "scrap_inventory"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "scrap_writeoff_items_writeoff_fkey"
            columns: ["writeoff_id"]
            isOneToOne: false
            referencedRelation: "scrap_writeoff"
            referencedColumns: ["id"]
          },
        ]
      }
      site_workshops: {
        Row: {
          location_id: string
          site_id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          location_id: string
          site_id: string
          updated_at?: string
        }
        Update: {
          location_id?: string
          site_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "site_workshops_location_id_fkey"
            columns: ["location_id"]
            isOneToOne: false
            referencedRelation: "workshop_locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "site_workshops_site_id_fkey"
            columns: ["site_id"]
            isOneToOne: true
            referencedRelation: "sites"
            referencedColumns: ["id"]
          },
        ]
      }
      sites: {
        Row: {
          corp_id: number | null
          created_at: string | null
          display_name: string | null
          id: string
          is_active: boolean | null
          name: string
        }
        ComputedFields: never
        Insert: {
          corp_id?: number | null
          created_at?: string | null
          display_name?: string | null
          id?: string
          is_active?: boolean | null
          name: string
        }
        Update: {
          corp_id?: number | null
          created_at?: string | null
          display_name?: string | null
          id?: string
          is_active?: boolean | null
          name?: string
        }
        Relationships: []
      }
      sla_events: {
        Row: {
          created_at: string | null
          created_by: string
          event_type: string
          id: string
          metadata: Json | null
          ticket_id: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string | null
          created_by: string
          event_type: string
          id?: string
          metadata?: Json | null
          ticket_id?: string | null
        }
        Update: {
          created_at?: string | null
          created_by?: string
          event_type?: string
          id?: string
          metadata?: Json | null
          ticket_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "sla_events_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sla_events_ticket_id_fkey"
            columns: ["ticket_id"]
            isOneToOne: false
            referencedRelation: "tickets"
            referencedColumns: ["id"]
          },
        ]
      }
      sla_holiday_changes: {
        Row: {
          action: string
          description: string | null
          holiday_date: string
          id: string
          performed_at: string
          performed_by: string | null
          performed_by_name: string | null
          reason: string
        }
        ComputedFields: never
        Insert: {
          action?: string
          description?: string | null
          holiday_date: string
          id?: string
          performed_at?: string
          performed_by?: string | null
          performed_by_name?: string | null
          reason?: string
        }
        Update: {
          action?: string
          description?: string | null
          holiday_date?: string
          id?: string
          performed_at?: string
          performed_by?: string | null
          performed_by_name?: string | null
          reason?: string
        }
        Relationships: []
      }
      sla_version_turnaround: {
        Row: {
          category: Database["public"]["Enums"]["issue_category"]
          severity: Database["public"]["Enums"]["issue_severity"]
          sla_days: number
          version_id: string
        }
        ComputedFields: never
        Insert: {
          category: Database["public"]["Enums"]["issue_category"]
          severity: Database["public"]["Enums"]["issue_severity"]
          sla_days?: number
          version_id: string
        }
        Update: {
          category?: Database["public"]["Enums"]["issue_category"]
          severity?: Database["public"]["Enums"]["issue_severity"]
          sla_days?: number
          version_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "sla_version_turnaround_version_id_fkey"
            columns: ["version_id"]
            isOneToOne: false
            referencedRelation: "sla_versions"
            referencedColumns: ["id"]
          },
        ]
      }
      sla_versions: {
        Row: {
          acceptance_days: number
          cancel_reason: string | null
          cancelled_at: string | null
          cancelled_by: string | null
          cancelled_by_name: string | null
          created_at: string
          created_by: string | null
          created_by_name: string | null
          id: string
          reason: string
          starts_at: string
          version_number: number
          weekly_offs: number[]
        }
        ComputedFields: never
        Insert: {
          acceptance_days?: number
          cancel_reason?: string | null
          cancelled_at?: string | null
          cancelled_by?: string | null
          cancelled_by_name?: string | null
          created_at?: string
          created_by?: string | null
          created_by_name?: string | null
          id?: string
          reason?: string
          starts_at?: string
          version_number: number
          weekly_offs?: number[]
        }
        Update: {
          acceptance_days?: number
          cancel_reason?: string | null
          cancelled_at?: string | null
          cancelled_by?: string | null
          cancelled_by_name?: string | null
          created_at?: string
          created_by?: string | null
          created_by_name?: string | null
          id?: string
          reason?: string
          starts_at?: string
          version_number?: number
          weekly_offs?: number[]
        }
        Relationships: []
      }
      spare_removals: {
        Row: {
          added_at: string | null
          added_by: string | null
          cost: number | null
          id: string
          issue_category: string | null
          issue_description: string | null
          issue_id: string | null
          issue_part_id: string
          job_card_id: string | null
          job_card_number: number | null
          location_id: string | null
          part_id: string
          quantity: number
          removed_at: string
          removed_by: string | null
          removed_by_name: string | null
          stock_draws: NonNullable<Json>
          transfer_from: string | null
          transfer_quantity: number | null
          transfer_to: string | null
          vehicle_number: string | null
          workshop_name: string | null
        }
        ComputedFields: never
        Insert: {
          added_at?: string | null
          added_by?: string | null
          cost?: number | null
          id?: string
          issue_category?: string | null
          issue_description?: string | null
          issue_id?: string | null
          issue_part_id: string
          job_card_id?: string | null
          job_card_number?: number | null
          location_id?: string | null
          part_id: string
          quantity: number
          removed_at?: string
          removed_by?: string | null
          removed_by_name?: string | null
          stock_draws?: NonNullable<Json>
          transfer_from?: string | null
          transfer_quantity?: number | null
          transfer_to?: string | null
          vehicle_number?: string | null
          workshop_name?: string | null
        }
        Update: {
          added_at?: string | null
          added_by?: string | null
          cost?: number | null
          id?: string
          issue_category?: string | null
          issue_description?: string | null
          issue_id?: string | null
          issue_part_id?: string
          job_card_id?: string | null
          job_card_number?: number | null
          location_id?: string | null
          part_id?: string
          quantity?: number
          removed_at?: string
          removed_by?: string | null
          removed_by_name?: string | null
          stock_draws?: NonNullable<Json>
          transfer_from?: string | null
          transfer_quantity?: number | null
          transfer_to?: string | null
          vehicle_number?: string | null
          workshop_name?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "spare_removals_part_id_fkey"
            columns: ["part_id"]
            isOneToOne: false
            referencedRelation: "parts"
            referencedColumns: ["id"]
          },
        ]
      }
      spare_transfers: {
        Row: {
          amount: number
          from_company: string
          gst: number
          gst_breakdown: NonNullable<Json>
          id: string
          issue_id: string | null
          issue_part_id: string
          job_card_id: string | null
          job_card_number: number | null
          part_id: string
          part_name: string
          posted_at: string
          posted_by: string | null
          posted_by_name: string | null
          quantity: number
          reversed_at: string | null
          reversed_by: string | null
          reversed_by_name: string | null
          source: string
          status: string
          to_company: string
          unit: string | null
          vehicle_number: string | null
        }
        ComputedFields: never
        Insert: {
          amount: number
          from_company: string
          gst: number
          gst_breakdown?: NonNullable<Json>
          id?: string
          issue_id?: string | null
          issue_part_id: string
          job_card_id?: string | null
          job_card_number?: number | null
          part_id: string
          part_name: string
          posted_at?: string
          posted_by?: string | null
          posted_by_name?: string | null
          quantity: number
          reversed_at?: string | null
          reversed_by?: string | null
          reversed_by_name?: string | null
          source?: string
          status?: string
          to_company: string
          unit?: string | null
          vehicle_number?: string | null
        }
        Update: {
          amount?: number
          from_company?: string
          gst?: number
          gst_breakdown?: NonNullable<Json>
          id?: string
          issue_id?: string | null
          issue_part_id?: string
          job_card_id?: string | null
          job_card_number?: number | null
          part_id?: string
          part_name?: string
          posted_at?: string
          posted_by?: string | null
          posted_by_name?: string | null
          quantity?: number
          reversed_at?: string | null
          reversed_by?: string | null
          reversed_by_name?: string | null
          source?: string
          status?: string
          to_company?: string
          unit?: string | null
          vehicle_number?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "spare_transfers_part_id_fkey"
            columns: ["part_id"]
            isOneToOne: false
            referencedRelation: "parts"
            referencedColumns: ["id"]
          },
        ]
      }
      stock_audit_item_reasons: {
        Row: {
          audit_item_id: string
          id: string
          notes: string | null
          quantity: number
          reason: string
          sort_order: number
        }
        ComputedFields: never
        Insert: {
          audit_item_id: string
          id?: string
          notes?: string | null
          quantity: number
          reason: string
          sort_order?: number
        }
        Update: {
          audit_item_id?: string
          id?: string
          notes?: string | null
          quantity?: number
          reason?: string
          sort_order?: number
        }
        Relationships: [
          {
            foreignKeyName: "stock_audit_item_reasons_audit_item_id_fkey"
            columns: ["audit_item_id"]
            isOneToOne: false
            referencedRelation: "stock_audit_items"
            referencedColumns: ["id"]
          },
        ]
      }
      stock_audit_items: {
        Row: {
          added_from_late_entry: boolean
          applied_delta: number | null
          audit_id: string
          company: string
          counted_qty: number | null
          final_qty: number | null
          found_unit_cost: number | null
          id: string
          late_qty: number
          moved_during_audit: number | null
          part_id: string
          part_name_snapshot: string
          part_number_snapshot: string | null
          reason: string | null
          reason_notes: string | null
          split_by_hand: boolean
          split_note: Json | null
          system_qty: number
          unit_snapshot: string
          unit_value_snapshot: number | null
          variance: number | null
          variance_value: number | null
          was_found_row: boolean
          stock_audit_item_last_price: Json | null
        }
        ComputedFields: "stock_audit_item_last_price"
        Insert: {
          added_from_late_entry?: boolean
          applied_delta?: number | null
          audit_id: string
          company?: string
          counted_qty?: number | null
          final_qty?: number | null
          found_unit_cost?: number | null
          id?: string
          late_qty?: number
          moved_during_audit?: number | null
          part_id: string
          part_name_snapshot?: string
          part_number_snapshot?: string | null
          reason?: string | null
          reason_notes?: string | null
          split_by_hand?: boolean
          split_note?: Json | null
          system_qty?: number
          unit_snapshot?: string
          unit_value_snapshot?: number | null
          variance?: never
          variance_value?: number | null
          was_found_row?: boolean
        }
        Update: {
          added_from_late_entry?: boolean
          applied_delta?: number | null
          audit_id?: string
          company?: string
          counted_qty?: number | null
          final_qty?: number | null
          found_unit_cost?: number | null
          id?: string
          late_qty?: number
          moved_during_audit?: number | null
          part_id?: string
          part_name_snapshot?: string
          part_number_snapshot?: string | null
          reason?: string | null
          reason_notes?: string | null
          split_by_hand?: boolean
          split_note?: Json | null
          system_qty?: number
          unit_snapshot?: string
          unit_value_snapshot?: number | null
          variance?: never
          variance_value?: number | null
          was_found_row?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "stock_audit_items_audit_id_fkey"
            columns: ["audit_id"]
            isOneToOne: false
            referencedRelation: "stock_audits"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_audit_items_part_id_fkey"
            columns: ["part_id"]
            isOneToOne: false
            referencedRelation: "parts"
            referencedColumns: ["id"]
          },
        ]
      }
      stock_audit_late_entries: {
        Row: {
          audit_id: string
          company: string
          entry: NonNullable<Json>
          id: string
          part_id: string
          quantity: number
          source_id: string
          taken_in_update_id: string
          taken_out_reason: string | null
          taken_out_update_id: string | null
        }
        ComputedFields: never
        Insert: {
          audit_id: string
          company: string
          entry?: NonNullable<Json>
          id?: string
          part_id: string
          quantity: number
          source_id: string
          taken_in_update_id: string
          taken_out_reason?: string | null
          taken_out_update_id?: string | null
        }
        Update: {
          audit_id?: string
          company?: string
          entry?: NonNullable<Json>
          id?: string
          part_id?: string
          quantity?: number
          source_id?: string
          taken_in_update_id?: string
          taken_out_reason?: string | null
          taken_out_update_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "stock_audit_late_entries_audit_id_fkey"
            columns: ["audit_id"]
            isOneToOne: false
            referencedRelation: "stock_audits"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_audit_late_entries_taken_in_update_id_fkey"
            columns: ["taken_in_update_id"]
            isOneToOne: false
            referencedRelation: "stock_audit_late_updates"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_audit_late_entries_taken_out_update_id_fkey"
            columns: ["taken_out_update_id"]
            isOneToOne: false
            referencedRelation: "stock_audit_late_updates"
            referencedColumns: ["id"]
          },
        ]
      }
      stock_audit_late_updates: {
        Row: {
          audit_id: string
          created_at: string
          id: string
          note: string | null
          performed_by: string | null
          performed_by_name: string
        }
        ComputedFields: never
        Insert: {
          audit_id: string
          created_at?: string
          id?: string
          note?: string | null
          performed_by?: string | null
          performed_by_name?: string
        }
        Update: {
          audit_id?: string
          created_at?: string
          id?: string
          note?: string | null
          performed_by?: string | null
          performed_by_name?: string
        }
        Relationships: [
          {
            foreignKeyName: "stock_audit_late_updates_audit_id_fkey"
            columns: ["audit_id"]
            isOneToOne: false
            referencedRelation: "stock_audits"
            referencedColumns: ["id"]
          },
        ]
      }
      stock_audits: {
        Row: {
          audit_number: number
          cancel_reason: string | null
          cancelled_at: string | null
          cancelled_by: string | null
          cancelled_by_name: string
          completed_at: string | null
          completed_by: string | null
          completed_by_name: string
          counts_uploaded_at: string | null
          counts_uploaded_by: string | null
          counts_uploaded_by_name: string
          id: string
          location_id: string
          net_units: number
          net_value: number
          notes: string | null
          started_at: string
          started_by: string | null
          started_by_name: string
          status: string
          total_parts: number
          unvalued_parts: number
          variance_parts: number
        }
        ComputedFields: never
        Insert: {
          audit_number?: number
          cancel_reason?: string | null
          cancelled_at?: string | null
          cancelled_by?: string | null
          cancelled_by_name?: string
          completed_at?: string | null
          completed_by?: string | null
          completed_by_name?: string
          counts_uploaded_at?: string | null
          counts_uploaded_by?: string | null
          counts_uploaded_by_name?: string
          id?: string
          location_id: string
          net_units?: number
          net_value?: number
          notes?: string | null
          started_at?: string
          started_by?: string | null
          started_by_name?: string
          status?: string
          total_parts?: number
          unvalued_parts?: number
          variance_parts?: number
        }
        Update: {
          audit_number?: number
          cancel_reason?: string | null
          cancelled_at?: string | null
          cancelled_by?: string | null
          cancelled_by_name?: string
          completed_at?: string | null
          completed_by?: string | null
          completed_by_name?: string
          counts_uploaded_at?: string | null
          counts_uploaded_by?: string | null
          counts_uploaded_by_name?: string
          id?: string
          location_id?: string
          net_units?: number
          net_value?: number
          notes?: string | null
          started_at?: string
          started_by?: string | null
          started_by_name?: string
          status?: string
          total_parts?: number
          unvalued_parts?: number
          variance_parts?: number
        }
        Relationships: [
          {
            foreignKeyName: "stock_audits_cancelled_by_fkey"
            columns: ["cancelled_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_audits_completed_by_fkey"
            columns: ["completed_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_audits_counts_uploaded_by_fkey"
            columns: ["counts_uploaded_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_audits_location_id_fkey"
            columns: ["location_id"]
            isOneToOne: false
            referencedRelation: "workshop_locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_audits_started_by_fkey"
            columns: ["started_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      stock_cost_draws: {
        Row: {
          amount: number | null
          audit_item_id: string | null
          company: string
          found_audit_item_id: string | null
          id: string
          issue_part_id: string | null
          opening_lot_id: string | null
          part_id: string
          purchase_item_id: string | null
          quantity: number
          unit_cost: number | null
        }
        ComputedFields: never
        Insert: {
          amount?: never
          audit_item_id?: string | null
          company: string
          found_audit_item_id?: string | null
          id?: string
          issue_part_id?: string | null
          opening_lot_id?: string | null
          part_id: string
          purchase_item_id?: string | null
          quantity: number
          unit_cost?: number | null
        }
        Update: {
          amount?: never
          audit_item_id?: string | null
          company?: string
          found_audit_item_id?: string | null
          id?: string
          issue_part_id?: string | null
          opening_lot_id?: string | null
          part_id?: string
          purchase_item_id?: string | null
          quantity?: number
          unit_cost?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "stock_cost_draws_audit_item_id_fkey"
            columns: ["audit_item_id"]
            isOneToOne: false
            referencedRelation: "stock_audit_items"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_cost_draws_found_audit_item_id_fkey"
            columns: ["found_audit_item_id"]
            isOneToOne: false
            referencedRelation: "stock_audit_items"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_cost_draws_issue_part_id_fkey"
            columns: ["issue_part_id"]
            isOneToOne: false
            referencedRelation: "issue_parts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_cost_draws_opening_lot_id_fkey"
            columns: ["opening_lot_id"]
            isOneToOne: false
            referencedRelation: "opening_stock_lots"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_cost_draws_part_id_fkey"
            columns: ["part_id"]
            isOneToOne: false
            referencedRelation: "parts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_cost_draws_purchase_item_id_fkey"
            columns: ["purchase_item_id"]
            isOneToOne: false
            referencedRelation: "purchase_invoice_items"
            referencedColumns: ["id"]
          },
        ]
      }
      stock_movements: {
        Row: {
          company: string
          detail: NonNullable<Json>
          id: string
          kind: string
          location_id: string
          parent_id: string | null
          part_id: string
          performed_by: string | null
          performed_by_name: string
          quantity: number
          recorded_at: string
          reference: string | null
          source_id: string | null
          stock_after: number
        }
        ComputedFields: never
        Insert: {
          company: string
          detail?: NonNullable<Json>
          id?: string
          kind: string
          location_id: string
          parent_id?: string | null
          part_id: string
          performed_by?: string | null
          performed_by_name?: string
          quantity: number
          recorded_at?: string
          reference?: string | null
          source_id?: string | null
          stock_after: number
        }
        Update: {
          company?: string
          detail?: NonNullable<Json>
          id?: string
          kind?: string
          location_id?: string
          parent_id?: string | null
          part_id?: string
          performed_by?: string | null
          performed_by_name?: string
          quantity?: number
          recorded_at?: string
          reference?: string | null
          source_id?: string | null
          stock_after?: number
        }
        Relationships: []
      }
      stock_transfer_items: {
        Row: {
          company: string
          id: string
          part_id: string
          quantity: number
          transfer_id: string
        }
        ComputedFields: never
        Insert: {
          company?: string
          id?: string
          part_id: string
          quantity: number
          transfer_id: string
        }
        Update: {
          company?: string
          id?: string
          part_id?: string
          quantity?: number
          transfer_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "stock_transfer_items_part_id_fkey"
            columns: ["part_id"]
            isOneToOne: false
            referencedRelation: "parts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_transfer_items_transfer_id_fkey"
            columns: ["transfer_id"]
            isOneToOne: false
            referencedRelation: "stock_transfers"
            referencedColumns: ["id"]
          },
        ]
      }
      stock_transfers: {
        Row: {
          from_location_id: string
          id: string
          notes: string | null
          to_location_id: string
          transferred_at: string
          transferred_by: string | null
        }
        ComputedFields: never
        Insert: {
          from_location_id: string
          id?: string
          notes?: string | null
          to_location_id: string
          transferred_at?: string
          transferred_by?: string | null
        }
        Update: {
          from_location_id?: string
          id?: string
          notes?: string | null
          to_location_id?: string
          transferred_at?: string
          transferred_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "stock_transfers_from_location_id_fkey"
            columns: ["from_location_id"]
            isOneToOne: false
            referencedRelation: "workshop_locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_transfers_to_location_id_fkey"
            columns: ["to_location_id"]
            isOneToOne: false
            referencedRelation: "workshop_locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_transfers_transferred_by_fkey"
            columns: ["transferred_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      supplier_ledger_adjustments: {
        Row: {
          amount: number | null
          as_of: string
          company: string
          confirmed_against: string
          confirmed_balance: number
          created_at: string
          created_by: string | null
          id: string
          reason: string
          reverse_reason: string | null
          reversed_at: string | null
          reversed_by: string | null
          status: string
          supplier_id: string
          system_balance: number
        }
        ComputedFields: never
        Insert: {
          amount?: never
          as_of: string
          company?: string
          confirmed_against: string
          confirmed_balance: number
          created_at?: string
          created_by?: string | null
          id?: string
          reason: string
          reverse_reason?: string | null
          reversed_at?: string | null
          reversed_by?: string | null
          status?: string
          supplier_id: string
          system_balance: number
        }
        Update: {
          amount?: never
          as_of?: string
          company?: string
          confirmed_against?: string
          confirmed_balance?: number
          created_at?: string
          created_by?: string | null
          id?: string
          reason?: string
          reverse_reason?: string | null
          reversed_at?: string | null
          reversed_by?: string | null
          status?: string
          supplier_id?: string
          system_balance?: number
        }
        Relationships: [
          {
            foreignKeyName: "supplier_ledger_adjustments_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "supplier_ledger_adjustments_reversed_by_fkey"
            columns: ["reversed_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "supplier_ledger_adjustments_supplier_id_fkey"
            columns: ["supplier_id"]
            isOneToOne: false
            referencedRelation: "suppliers"
            referencedColumns: ["id"]
          },
        ]
      }
      supplier_payment_links: {
        Row: {
          adjustment_id: string | null
          advance_id: string | null
          amount: number
          created_at: string
          id: string
          invoice_id: string | null
          payment_id: string
        }
        ComputedFields: never
        Insert: {
          adjustment_id?: string | null
          advance_id?: string | null
          amount: number
          created_at?: string
          id?: string
          invoice_id?: string | null
          payment_id: string
        }
        Update: {
          adjustment_id?: string | null
          advance_id?: string | null
          amount?: number
          created_at?: string
          id?: string
          invoice_id?: string | null
          payment_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "supplier_payment_links_adjustment_id_fkey"
            columns: ["adjustment_id"]
            isOneToOne: false
            referencedRelation: "supplier_ledger_adjustments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "supplier_payment_links_advance_id_fkey"
            columns: ["advance_id"]
            isOneToOne: false
            referencedRelation: "supplier_payments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "supplier_payment_links_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "outsource_invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "supplier_payment_links_payment_id_fkey"
            columns: ["payment_id"]
            isOneToOne: false
            referencedRelation: "supplier_payments"
            referencedColumns: ["id"]
          },
        ]
      }
      supplier_payments: {
        Row: {
          amount_paid: number
          bank: string | null
          cancel_reason: string | null
          cancelled_at: string | null
          cancelled_by: string | null
          company: string
          created_at: string
          id: string
          is_advance: boolean
          ledger: string
          paid_on: string
          payment_method: string | null
          recorded_by: string | null
          status: string
          supplier_id: string
          tds_amount: number
          utr: string | null
        }
        ComputedFields: never
        Insert: {
          amount_paid?: number
          bank?: string | null
          cancel_reason?: string | null
          cancelled_at?: string | null
          cancelled_by?: string | null
          company?: string
          created_at?: string
          id?: string
          is_advance?: boolean
          ledger?: string
          paid_on: string
          payment_method?: string | null
          recorded_by?: string | null
          status?: string
          supplier_id: string
          tds_amount?: number
          utr?: string | null
        }
        Update: {
          amount_paid?: number
          bank?: string | null
          cancel_reason?: string | null
          cancelled_at?: string | null
          cancelled_by?: string | null
          company?: string
          created_at?: string
          id?: string
          is_advance?: boolean
          ledger?: string
          paid_on?: string
          payment_method?: string | null
          recorded_by?: string | null
          status?: string
          supplier_id?: string
          tds_amount?: number
          utr?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "supplier_payments_cancelled_by_fkey"
            columns: ["cancelled_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "supplier_payments_recorded_by_fkey"
            columns: ["recorded_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "supplier_payments_supplier_id_fkey"
            columns: ["supplier_id"]
            isOneToOne: false
            referencedRelation: "suppliers"
            referencedColumns: ["id"]
          },
        ]
      }
      suppliers: {
        Row: {
          account_holder_name: string | null
          account_number: string | null
          account_type: string | null
          accounts_contact_name: string | null
          accounts_contact_number: string | null
          accounts_email: string | null
          bank_branch: string | null
          bank_name: string | null
          brand_spares_usage: string | null
          cancelled_cheque_url: string | null
          created_at: string | null
          created_by: string | null
          created_via: string
          email: string | null
          entity_name: string
          entity_type: string | null
          entity_type_other: string | null
          esi_certificate_url: string | null
          esi_registration_number: string | null
          gst_certificate_url: string | null
          gst_registration_type: string | null
          gstin: string | null
          id: string
          ifsc_code: string | null
          labour_license_number: string | null
          major_clients: string | null
          msme_udyam_number: string | null
          nature_of_work: string
          owner_contact: string
          owner_email: string | null
          owner_name: string
          pan_copy_url: string | null
          pan_number: string | null
          payment_terms_days: number | null
          pf_certificate_url: string | null
          pf_registration_number: string | null
          po_communication_emails: string | null
          registered_office_address: string
          sales_contact_name: string | null
          sales_contact_number: string | null
          sales_email: string | null
          skilled_manpower_available: boolean | null
          status: string | null
          submitted_by: string | null
          supplier_number: number
          tds_default: boolean
          udyam_certificate_url: string | null
          workshop_address: string | null
          years_of_experience: string | null
        }
        ComputedFields: never
        Insert: {
          account_holder_name?: string | null
          account_number?: string | null
          account_type?: string | null
          accounts_contact_name?: string | null
          accounts_contact_number?: string | null
          accounts_email?: string | null
          bank_branch?: string | null
          bank_name?: string | null
          brand_spares_usage?: string | null
          cancelled_cheque_url?: string | null
          created_at?: string | null
          created_by?: string | null
          created_via?: string
          email?: string | null
          entity_name: string
          entity_type?: string | null
          entity_type_other?: string | null
          esi_certificate_url?: string | null
          esi_registration_number?: string | null
          gst_certificate_url?: string | null
          gst_registration_type?: string | null
          gstin?: string | null
          id?: string
          ifsc_code?: string | null
          labour_license_number?: string | null
          major_clients?: string | null
          msme_udyam_number?: string | null
          nature_of_work: string
          owner_contact: string
          owner_email?: string | null
          owner_name: string
          pan_copy_url?: string | null
          pan_number?: string | null
          payment_terms_days?: number | null
          pf_certificate_url?: string | null
          pf_registration_number?: string | null
          po_communication_emails?: string | null
          registered_office_address: string
          sales_contact_name?: string | null
          sales_contact_number?: string | null
          sales_email?: string | null
          skilled_manpower_available?: boolean | null
          status?: string | null
          submitted_by?: string | null
          supplier_number?: never
          tds_default?: boolean
          udyam_certificate_url?: string | null
          workshop_address?: string | null
          years_of_experience?: string | null
        }
        Update: {
          account_holder_name?: string | null
          account_number?: string | null
          account_type?: string | null
          accounts_contact_name?: string | null
          accounts_contact_number?: string | null
          accounts_email?: string | null
          bank_branch?: string | null
          bank_name?: string | null
          brand_spares_usage?: string | null
          cancelled_cheque_url?: string | null
          created_at?: string | null
          created_by?: string | null
          created_via?: string
          email?: string | null
          entity_name?: string
          entity_type?: string | null
          entity_type_other?: string | null
          esi_certificate_url?: string | null
          esi_registration_number?: string | null
          gst_certificate_url?: string | null
          gst_registration_type?: string | null
          gstin?: string | null
          id?: string
          ifsc_code?: string | null
          labour_license_number?: string | null
          major_clients?: string | null
          msme_udyam_number?: string | null
          nature_of_work?: string
          owner_contact?: string
          owner_email?: string | null
          owner_name?: string
          pan_copy_url?: string | null
          pan_number?: string | null
          payment_terms_days?: number | null
          pf_certificate_url?: string | null
          pf_registration_number?: string | null
          po_communication_emails?: string | null
          registered_office_address?: string
          sales_contact_name?: string | null
          sales_contact_number?: string | null
          sales_email?: string | null
          skilled_manpower_available?: boolean | null
          status?: string | null
          submitted_by?: string | null
          supplier_number?: never
          tds_default?: boolean
          udyam_certificate_url?: string | null
          workshop_address?: string | null
          years_of_experience?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "suppliers_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      system_settings: {
        Row: {
          description: string | null
          key: string
          updated_at: string | null
          value: string
        }
        ComputedFields: never
        Insert: {
          description?: string | null
          key: string
          updated_at?: string | null
          value: string
        }
        Update: {
          description?: string | null
          key?: string
          updated_at?: string | null
          value?: string
        }
        Relationships: []
      }
      tds_ledger_adjustments: {
        Row: {
          amount: number | null
          as_of: string
          company: string
          confirmed_against: string
          confirmed_balance: number
          created_at: string
          created_by: string | null
          id: string
          reason: string
          reverse_reason: string | null
          reversed_at: string | null
          reversed_by: string | null
          status: string
          system_balance: number
        }
        ComputedFields: never
        Insert: {
          amount?: never
          as_of: string
          company?: string
          confirmed_against: string
          confirmed_balance: number
          created_at?: string
          created_by?: string | null
          id?: string
          reason: string
          reverse_reason?: string | null
          reversed_at?: string | null
          reversed_by?: string | null
          status?: string
          system_balance: number
        }
        Update: {
          amount?: never
          as_of?: string
          company?: string
          confirmed_against?: string
          confirmed_balance?: number
          created_at?: string
          created_by?: string | null
          id?: string
          reason?: string
          reverse_reason?: string | null
          reversed_at?: string | null
          reversed_by?: string | null
          status?: string
          system_balance?: number
        }
        Relationships: []
      }
      tds_payment_links: {
        Row: {
          adjustment_id: string | null
          amount: number
          created_at: string
          id: string
          invoice_id: string | null
          payment_id: string
        }
        ComputedFields: never
        Insert: {
          adjustment_id?: string | null
          amount: number
          created_at?: string
          id?: string
          invoice_id?: string | null
          payment_id: string
        }
        Update: {
          adjustment_id?: string | null
          amount?: number
          created_at?: string
          id?: string
          invoice_id?: string | null
          payment_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "tds_payment_links_adjustment_id_fkey"
            columns: ["adjustment_id"]
            isOneToOne: false
            referencedRelation: "tds_ledger_adjustments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tds_payment_links_payment_id_fkey"
            columns: ["payment_id"]
            isOneToOne: false
            referencedRelation: "tds_payments"
            referencedColumns: ["id"]
          },
        ]
      }
      tds_payments: {
        Row: {
          amount: number
          bank: string | null
          cancel_reason: string | null
          cancelled_at: string | null
          cancelled_by: string | null
          challan_no: string
          company: string
          created_at: string
          id: string
          paid_on: string
          payment_method: string
          recorded_by: string | null
          status: string
          utr: string | null
        }
        ComputedFields: never
        Insert: {
          amount: number
          bank?: string | null
          cancel_reason?: string | null
          cancelled_at?: string | null
          cancelled_by?: string | null
          challan_no: string
          company?: string
          created_at?: string
          id?: string
          paid_on: string
          payment_method: string
          recorded_by?: string | null
          status?: string
          utr?: string | null
        }
        Update: {
          amount?: number
          bank?: string | null
          cancel_reason?: string | null
          cancelled_at?: string | null
          cancelled_by?: string | null
          challan_no?: string
          company?: string
          created_at?: string
          id?: string
          paid_on?: string
          payment_method?: string
          recorded_by?: string | null
          status?: string
          utr?: string | null
        }
        Relationships: []
      }
      tds_rate_changes: {
        Row: {
          changes: NonNullable<Json>
          created_at: string
          id: string
          performed_by: string | null
          performed_by_name: string | null
          reason: string
        }
        ComputedFields: never
        Insert: {
          changes: NonNullable<Json>
          created_at?: string
          id?: string
          performed_by?: string | null
          performed_by_name?: string | null
          reason: string
        }
        Update: {
          changes?: NonNullable<Json>
          created_at?: string
          id?: string
          performed_by?: string | null
          performed_by_name?: string | null
          reason?: string
        }
        Relationships: []
      }
      tds_rates: {
        Row: {
          letter: string
          rate: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          letter: string
          rate: number
          updated_at?: string
        }
        Update: {
          letter?: string
          rate?: number
          updated_at?: string
        }
        Relationships: []
      }
      tickets: {
        Row: {
          acceptance_sla_end_date: string | null
          acceptance_sla_status:
            | Database["public"]["Enums"]["sla_status_enum"]
            | null
          closed_at: string | null
          created_at: string | null
          created_by_user_id: string
          final_sla_end_date: string | null
          id: string
          initial_remarks: string | null
          is_duplicate: boolean | null
          merged_into_ticket_id: string | null
          overall_sla_status:
            | Database["public"]["Enums"]["sla_status_enum"]
            | null
          photos: string[] | null
          rejected_at: string | null
          rejected_reason: string | null
          rejection_comment: string | null
          rejection_reason: string | null
          resolved_at: string | null
          site: string
          sla_version_id: string | null
          source_batch_number: number | null
          source_batch_service_id: string | null
          status: Database["public"]["Enums"]["ticket_status_new"] | null
          supervisor_contact: string | null
          supervisor_id: string
          supervisor_name: string
          tat_days: number | null
          ticket_number: number
          vehicle_number: string
        }
        ComputedFields: never
        Insert: {
          acceptance_sla_end_date?: string | null
          acceptance_sla_status?:
            | Database["public"]["Enums"]["sla_status_enum"]
            | null
          closed_at?: string | null
          created_at?: string | null
          created_by_user_id: string
          final_sla_end_date?: string | null
          id?: string
          initial_remarks?: string | null
          is_duplicate?: boolean | null
          merged_into_ticket_id?: string | null
          overall_sla_status?:
            | Database["public"]["Enums"]["sla_status_enum"]
            | null
          photos?: string[] | null
          rejected_at?: string | null
          rejected_reason?: string | null
          rejection_comment?: string | null
          rejection_reason?: string | null
          resolved_at?: string | null
          site: string
          sla_version_id?: string | null
          source_batch_number?: number | null
          source_batch_service_id?: string | null
          status?: Database["public"]["Enums"]["ticket_status_new"] | null
          supervisor_contact?: string | null
          supervisor_id: string
          supervisor_name: string
          tat_days?: number | null
          ticket_number?: never
          vehicle_number: string
        }
        Update: {
          acceptance_sla_end_date?: string | null
          acceptance_sla_status?:
            | Database["public"]["Enums"]["sla_status_enum"]
            | null
          closed_at?: string | null
          created_at?: string | null
          created_by_user_id?: string
          final_sla_end_date?: string | null
          id?: string
          initial_remarks?: string | null
          is_duplicate?: boolean | null
          merged_into_ticket_id?: string | null
          overall_sla_status?:
            | Database["public"]["Enums"]["sla_status_enum"]
            | null
          photos?: string[] | null
          rejected_at?: string | null
          rejected_reason?: string | null
          rejection_comment?: string | null
          rejection_reason?: string | null
          resolved_at?: string | null
          site?: string
          sla_version_id?: string | null
          source_batch_number?: number | null
          source_batch_service_id?: string | null
          status?: Database["public"]["Enums"]["ticket_status_new"] | null
          supervisor_contact?: string | null
          supervisor_id?: string
          supervisor_name?: string
          tat_days?: number | null
          ticket_number?: never
          vehicle_number?: string
        }
        Relationships: [
          {
            foreignKeyName: "tickets_created_by_user_id_fkey"
            columns: ["created_by_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tickets_merged_into_ticket_id_fkey"
            columns: ["merged_into_ticket_id"]
            isOneToOne: false
            referencedRelation: "tickets"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tickets_site_fkey"
            columns: ["site"]
            isOneToOne: false
            referencedRelation: "sites"
            referencedColumns: ["name"]
          },
          {
            foreignKeyName: "tickets_sla_version_id_fkey"
            columns: ["sla_version_id"]
            isOneToOne: false
            referencedRelation: "sla_versions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tickets_source_batch_service_id_fkey"
            columns: ["source_batch_service_id"]
            isOneToOne: false
            referencedRelation: "batch_services"
            referencedColumns: ["id"]
          },
        ]
      }
      user_audit_logs: {
        Row: {
          action: string
          changed_fields: string[]
          id: string
          new_data: NonNullable<Json>
          old_data: NonNullable<Json>
          performed_at: string
          performed_by: string | null
          performed_by_name: string
          target_email: string
          target_name: string
          target_user_id: string
        }
        ComputedFields: never
        Insert: {
          action?: string
          changed_fields?: string[]
          id?: string
          new_data?: NonNullable<Json>
          old_data?: NonNullable<Json>
          performed_at?: string
          performed_by?: string | null
          performed_by_name?: string
          target_email?: string
          target_name?: string
          target_user_id: string
        }
        Update: {
          action?: string
          changed_fields?: string[]
          id?: string
          new_data?: NonNullable<Json>
          old_data?: NonNullable<Json>
          performed_at?: string
          performed_by?: string | null
          performed_by_name?: string
          target_email?: string
          target_name?: string
          target_user_id?: string
        }
        Relationships: []
      }
      user_settings: {
        Row: {
          created_at: string
          digest_preferences: Json | null
          notify_daily_digest: boolean | null
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          digest_preferences?: Json | null
          notify_daily_digest?: boolean | null
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          digest_preferences?: Json | null
          notify_daily_digest?: boolean | null
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      user_sites: {
        Row: {
          created_at: string | null
          id: string
          site_id: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string | null
          id?: string
          site_id: string
          user_id: string
        }
        Update: {
          created_at?: string | null
          id?: string
          site_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "user_sites_site_id_fkey"
            columns: ["site_id"]
            isOneToOne: false
            referencedRelation: "sites"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "user_sites_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      users: {
        Row: {
          contact: string | null
          created_at: string | null
          email: string
          employee_id: string
          employee_key: string | null
          id: string
          is_active: boolean | null
          name: string
          role: string
          site: string | null
        }
        ComputedFields: never
        Insert: {
          contact?: string | null
          created_at?: string | null
          email: string
          employee_id: string
          employee_key?: never
          id: string
          is_active?: boolean | null
          name: string
          role: string
          site?: string | null
        }
        Update: {
          contact?: string | null
          created_at?: string | null
          email?: string
          employee_id?: string
          employee_key?: never
          id?: string
          is_active?: boolean | null
          name?: string
          role?: string
          site?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "users_site_fkey"
            columns: ["site"]
            isOneToOne: false
            referencedRelation: "sites"
            referencedColumns: ["name"]
          },
        ]
      }
      vehicle_company_changes: {
        Row: {
          created_at: string
          gst_percent: number | null
          id: string
          kind: string
          new_company: string
          old_company: string
          performed_by: string | null
          performed_by_name: string | null
          registration_number: string
          sale_value: number | null
          vehicle_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          gst_percent?: number | null
          id?: string
          kind: string
          new_company: string
          old_company: string
          performed_by?: string | null
          performed_by_name?: string | null
          registration_number: string
          sale_value?: number | null
          vehicle_id: string
        }
        Update: {
          created_at?: string
          gst_percent?: number | null
          id?: string
          kind?: string
          new_company?: string
          old_company?: string
          performed_by?: string | null
          performed_by_name?: string | null
          registration_number?: string
          sale_value?: number | null
          vehicle_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "vehicle_company_changes_vehicle_id_fkey"
            columns: ["vehicle_id"]
            isOneToOne: false
            referencedRelation: "vehicles"
            referencedColumns: ["id"]
          },
        ]
      }
      vehicle_sites: {
        Row: {
          site_name: string
          vehicle_id: string
        }
        ComputedFields: never
        Insert: {
          site_name: string
          vehicle_id: string
        }
        Update: {
          site_name?: string
          vehicle_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "vehicle_sites_site_name_fkey"
            columns: ["site_name"]
            isOneToOne: false
            referencedRelation: "sites"
            referencedColumns: ["name"]
          },
          {
            foreignKeyName: "vehicle_sites_vehicle_id_fkey"
            columns: ["vehicle_id"]
            isOneToOne: false
            referencedRelation: "vehicles"
            referencedColumns: ["id"]
          },
        ]
      }
      vehicles: {
        Row: {
          company: string
          created_at: string | null
          id: string
          is_active: boolean | null
          make: string | null
          model: string | null
          notes: string | null
          raw_data: Json | null
          registration_number: string
          type: string | null
          year: number | null
        }
        ComputedFields: never
        Insert: {
          company?: string
          created_at?: string | null
          id?: string
          is_active?: boolean | null
          make?: string | null
          model?: string | null
          notes?: string | null
          raw_data?: Json | null
          registration_number: string
          type?: string | null
          year?: number | null
        }
        Update: {
          company?: string
          created_at?: string | null
          id?: string
          is_active?: boolean | null
          make?: string | null
          model?: string | null
          notes?: string | null
          raw_data?: Json | null
          registration_number?: string
          type?: string | null
          year?: number | null
        }
        Relationships: []
      }
      workshop_locations: {
        Row: {
          address: string | null
          created_at: string | null
          id: string
          is_active: boolean
          name: string
        }
        ComputedFields: never
        Insert: {
          address?: string | null
          created_at?: string | null
          id?: string
          is_active?: boolean
          name: string
        }
        Update: {
          address?: string | null
          created_at?: string | null
          id?: string
          is_active?: boolean
          name?: string
        }
        Relationships: []
      }
    }
    Views: {
      maintenance_dashboard_stats: {
        Row: {
          avg_tat_days: number | null
          completion_sla_violated: number | null
          inhouse_count: number | null
          outsource_count: number | null
          pending_tickets: number | null
          total_tickets: number | null
        }
        ComputedFields: never
        Relationships: []
      }
      supervisor_dashboard_stats: {
        Row: {
          accepted_count: number | null
          avg_csat_score: number | null
          completed_count: number | null
          pending_count: number | null
          rejected_count: number | null
          site: string | null
          sla_violated_count: number | null
        }
        ComputedFields: never
        Relationships: [
          {
            foreignKeyName: "tickets_site_fkey"
            columns: ["site"]
            isOneToOne: false
            referencedRelation: "sites"
            referencedColumns: ["name"]
          },
        ]
      }
    }
    Functions: {
      add_opening_stock_price: {
        Args: { p_part_id: string; p_price: Json }
        Returns: Json
      }
      add_part_pictures: {
        Args: { p_change: Json; p_part_id: string }
        Returns: Json
      }
      add_spare: { Args: { p_spare: Json }; Returns: Json }
      add_working_days: {
        Args: {
          n_days: number
          p_holidays: string[]
          p_weekly_offs: number[]
          start_ts: string
        }
        Returns: string
      }
      advance_ledger_lines: {
        Args: Record<PropertyKey, never>
        Returns: {
          amount: number
          batch_number: number
          company: string
          counts: boolean
          detail: Json
          due_date: string
          entry_at: string
          invoice_no: string
          job_card_number: number
          kind: string
          line_id: string
          person: string
        }[]
      }
      advance_open_items: {
        Args: { p_today: string }
        Returns: {
          amount: number
          batch_number: number
          bucket: string
          company: string
          due_date: string
          entry_at: string
          invoice_no: string
          job_card_number: number
          kind: string
          line_id: string
          person: string
          remaining: number
          run_date: string
          supplier: string
        }[]
      }
      advance_people: { Args: Record<PropertyKey, never>; Returns: string[] }
      analytics_drill_ids: {
        Args: { p_list: string; p_selection: Json }
        Returns: string[]
      }
      analytics_issue_rows: {
        Args: { p_filters: Json }
        Returns: {
          category: string
          issue_id: string
          job_card_type: string
          raised_on: string
          rated: boolean
          rating: string
          rating_pending: boolean
          severity: string
          site: string
          ticket_id: string
          ticket_number: number
          ticket_status: string
        }[]
      }
      analytics_labour_rows: {
        Args: { p_filters: Json }
        Returns: {
          attributed: boolean
          completed_on: string
          hours: number
          issue_id: string
          labour_id: string
          site: string
          technician_id: string
          technician_role: string
        }[]
      }
      analytics_row_matches: {
        Args: { p_row: Json; p_where: Json }
        Returns: boolean
      }
      analytics_ticket_rows: {
        Args: { p_filters: Json }
        Returns: {
          acceptance: string
          completion: string
          job_card_type: string
          overdue: boolean
          raised_on: string
          site: string
          status: string
          ticket_id: string
          ticket_number: number
        }[]
      }
      apply_part_stock_delta: {
        Args: {
          p_company: string
          p_delta: number
          p_location_id: string
          p_part_id: string
          p_source: Json
        }
        Returns: undefined
      }
      apply_sla_change: { Args: { p_change: Json }; Returns: Json }
      assert_ledger_company: { Args: { p_company: string }; Returns: undefined }
      assert_ledger_writer: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      assert_tds_reader: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      assert_tds_writer: { Args: { p_message: string }; Returns: undefined }
      assert_vehicle_assigned: {
        Args: { p_registration: string }
        Returns: undefined
      }
      audit_late_changed_message: {
        Args: { p_audit_id: string }
        Returns: string
      }
      audit_late_entries_now: { Args: { p_audit_id: string }; Returns: Json[] }
      audit_late_entry_rows: {
        Args: { p_audit_id: string }
        Returns: {
          company: string
          detail: Json
          family: string
          first_at: string
          kinds: string[]
          last_at: string
          parent_id: string
          part_id: string
          quantity: number
          recorded_by: string
          reference: string
          source_id: string
        }[]
      }
      audit_signed_qty: { Args: { p: number }; Returns: string }
      batch_activity_at: { Args: { p_batch_id: string }; Returns: string }
      batch_bill_line_keys: {
        Args: { p_keys: string[]; p_line: Json }
        Returns: string[]
      }
      batch_bill_line_name: { Args: { p_line: Json }; Returns: string }
      batch_bill_line_unit: { Args: { p_line: Json }; Returns: string }
      batch_bill_line_whole: { Args: { p_line: Json }; Returns: boolean }
      batch_bill_lines_problem: {
        Args: { p_bill: Json; p_rows: Json }
        Returns: string
      }
      batch_line_category: {
        Args: {
          p_chosen: Database["public"]["Enums"]["issue_category"]
          p_work_type: string
        }
        Returns: Database["public"]["Enums"]["issue_category"]
      }
      batch_line_issue_text: {
        Args: { p_batch_number: number; p_other: string; p_work_type: string }
        Returns: string
      }
      batch_part_ref: { Args: { p_issue_part_id: string }; Returns: string }
      batch_rated_message: {
        Args: { p_action: string; p_issue_ids: string[] }
        Returns: string
      }
      batch_row_category: {
        Args: {
          p_row: Omit<
            Database["public"]["Tables"]["batch_service_vehicles"]["Row"],
            Database["public"]["Tables"]["batch_service_vehicles"]["ComputedFields"]
          >
        }
        Returns: Database["public"]["Enums"]["issue_category"]
      }
      batch_row_issue_text: {
        Args: {
          p_bill: Json
          p_number: number
          p_row: Omit<
            Database["public"]["Tables"]["batch_service_vehicles"]["Row"],
            Database["public"]["Tables"]["batch_service_vehicles"]["ComputedFields"]
          >
        }
        Returns: string
      }
      batch_vehicle_shares: {
        Args: { p_bill: Json; p_keys: string[]; p_round_off: number }
        Returns: Json
      }
      batch_wanted_parts: {
        Args: { p_batch_id: string }
        Returns: {
          line_id: string
          part_id: string
          quantity: number
          vehicle_line_id: string
        }[]
      }
      can_read_outsource_invoice: {
        Args: { p_batch_service_id: string; p_job_card_id: string }
        Returns: boolean
      }
      can_read_ticket: { Args: { p_ticket_id: string }; Returns: boolean }
      cancel_advance_repayment: {
        Args: { p_reason: string; p_repayment_id: string }
        Returns: undefined
      }
      cancel_batch_service_invoice: {
        Args: { p_batch_id: string; p_reason: string }
        Returns: undefined
      }
      cancel_stock_audit: {
        Args: { p_audit_id: string; p_reason?: string }
        Returns: undefined
      }
      cancel_supplier_payment: {
        Args: { p_payment_id: string; p_reason: string }
        Returns: undefined
      }
      cancel_tds_payment: {
        Args: { p_payment_id: string; p_reason: string }
        Returns: undefined
      }
      change_part_picture: {
        Args: { p_change: Json; p_picture_id: string }
        Returns: undefined
      }
      check_pan_exists: { Args: { p_pan: string }; Returns: boolean }
      check_supplier_pan: {
        Args: { p_pan: string; p_supplier_id?: string }
        Returns: Json
      }
      clear_batch_part_scrap: {
        Args: { p_issue_part_id: string; p_why: string }
        Returns: undefined
      }
      close_job_card_with_scrap: {
        Args: {
          p_invoice_pending?: boolean
          p_job_card_id: string
          p_remarks: string
          p_scrap_decisions: Json
        }
        Returns: Json
      }
      company_ledger_lines: {
        Args: { p_company: string }
        Returns: {
          detail: Json
          doc_date: string
          entry_at: string
          gst: number
          gst_status: string
          kind: string
          line_id: string
          owed: number
          seq: number
          spend: number
        }[]
      }
      complete_invoice_resubmission: {
        Args: { p_before: Json; p_invoice_id: string; p_note: string }
        Returns: undefined
      }
      complete_stock_audit: { Args: { p_audit_id: string }; Returns: string }
      consumption_list_rows: {
        Args: { p_from: string; p_to: string }
        Returns: Json[]
      }
      decide_batch_parts: {
        Args: { p_batch_id: string; p_decisions: Json }
        Returns: Json
      }
      delete_issue_part_with_scrap_check: {
        Args: { p_issue_part_id: string }
        Returns: Json
      }
      end_of_ist_day: { Args: { p_date: string }; Returns: string }
      evaluate_acceptance_sla: {
        Args: { p_first_issue_created: string; p_ticket_id: string }
        Returns: Database["public"]["Enums"]["sla_status_enum"]
      }
      finalize_outsource_invoice: {
        Args: { p_job_card_id: string; p_remarks?: string }
        Returns: Json
      }
      get_advance_balances: {
        Args: { p_company: string }
        Returns: {
          due_next_wednesday: number
          due_this_wednesday: number
          last_reconciled_on: string
          last_repaid_on: string
          later: number
          overdue: number
          owed: number
          person: string
        }[]
      }
      get_advance_open_items: {
        Args: { p_company: string; p_person: string }
        Returns: {
          amount: number
          batch_number: number
          bucket: string
          due_date: string
          entry_at: string
          invoice_no: string
          job_card_number: number
          kind: string
          line_id: string
          remaining: number
          run_date: string
          supplier: string
        }[]
      }
      get_advance_repayment_choices: {
        Args: { p_company: string; p_person: string }
        Returns: Json
      }
      get_advance_statement: {
        Args: { p_company: string; p_person: string }
        Returns: {
          amount: number
          balance: number
          batch_number: number
          counts: boolean
          detail: Json
          due_date: string
          entry_at: string
          invoice_no: string
          job_card_number: number
          kind: string
          line_id: string
        }[]
      }
      get_audit_late_entries: { Args: { p_audit_id: string }; Returns: Json }
      get_batch_scrap: { Args: { p_batch_id: string }; Returns: Json }
      get_blocking_scrap_for_issue_part: {
        Args: { p_issue_part_id: string }
        Returns: Json
      }
      get_company_ledger: {
        Args: { p_company: string }
        Returns: {
          detail: Json
          doc_date: string
          entry_at: string
          gst: number
          gst_status: string
          kind: string
          line_id: string
          owed: number
          owed_balance: number
          spend: number
          spent_to_date: number
        }[]
      }
      get_consumption_list: { Args: { p_query?: Json }; Returns: Json }
      get_feedback_pending: { Args: { p_query?: Json }; Returns: Json }
      get_invoice_list: { Args: { p_query?: Json }; Returns: Json }
      get_issue_list: { Args: { p_query?: Json }; Returns: Json }
      get_job_card_list: { Args: { p_query?: Json }; Returns: Json }
      get_labour_list: { Args: { p_query?: Json }; Returns: Json }
      get_labour_report: {
        Args: { p_from: string; p_to: string }
        Returns: {
          attributed: boolean
          category: string
          completed_on: string
          description: string
          hours: number
          issue_id: string
          issue_number: string
          job_card_number: number
          site: string
          technician_employee_id: string
          technician_id: string
          technician_name: string
          technician_role: string
          vehicle_number: string
        }[]
      }
      get_maintenance_cost: { Args: { p_filters?: Json }; Returns: Json }
      get_maintenance_stats: { Args: { p_filters: Json }; Returns: Json }
      get_outsource_invoice_history: {
        Args: { p_invoice_id: string }
        Returns: {
          action: string
          changed_fields: string[]
          new_data: Json
          old_data: Json
          performed_at: string
          performed_by_name: string
          source: string
        }[]
      }
      get_part_history: { Args: { p_query: Json }; Returns: Json }
      get_supplier_balances: {
        Args: { p_company: string; p_supplier_id?: string }
        Returns: {
          awaiting_acceptance: number
          credit_days: number
          due_next_wednesday: number
          due_this_wednesday: number
          entity_name: string
          last_payment_on: string
          last_reconciled_on: string
          later: number
          outstanding: number
          overdue: number
          supplier_id: string
          supplier_number: number
          this_wednesday: string
        }[]
      }
      get_supplier_change_history: {
        Args: { p_supplier_id: string }
        Returns: {
          field: string
          new_value: Json
          old_value: Json
          performed_at: string
          performed_by_name: string
          reason: string
        }[]
      }
      get_supplier_open_items: {
        Args: { p_company: string; p_supplier_id: string }
        Returns: {
          amount: number
          batch_number: number
          bucket: string
          due_date: string
          entry_at: string
          invoice_no: string
          job_card_number: number
          kind: string
          line_id: string
          remaining: number
          run_date: string
        }[]
      }
      get_supplier_payment_choices: {
        Args: { p_company: string; p_supplier_id: string }
        Returns: Json
      }
      get_supplier_statement: {
        Args: { p_company: string; p_supplier_id: string }
        Returns: {
          amount: number
          balance: number
          batch_number: number
          counts: boolean
          detail: Json
          due_date: string
          entry_at: string
          invoice_id: string
          invoice_no: string
          job_card_number: number
          kind: string
          line_id: string
        }[]
      }
      get_tds_balance: {
        Args: { p_company: string }
        Returns: {
          due_next: number
          last_paid_on: string
          last_reconciled_on: string
          later: number
          next_due_date: string
          overdue: number
          owed: number
        }[]
      }
      get_tds_payment_choices: { Args: { p_company: string }; Returns: Json }
      get_tds_statement: {
        Args: { p_company: string }
        Returns: {
          amount: number
          balance: number
          counts: boolean
          detail: Json
          due_date: string
          entry_at: string
          kind: string
          line_id: string
        }[]
      }
      get_ticket_creator_emails: {
        Args: { p_user_ids: string[] }
        Returns: Json
      }
      get_ticket_history: { Args: { p_ticket_id: string }; Returns: Json }
      get_ticket_job_cards: { Args: { p_ticket_id: string }; Returns: Json }
      get_ticket_list: { Args: { p_query?: Json }; Returns: Json }
      gst_breakdown_problem: {
        Args: { p_invoice_value: number; p_rows: Json }
        Returns: string
      }
      gst_breakdown_total: { Args: { p_rows: Json }; Returns: number }
      gst_rates: { Args: Record<PropertyKey, never>; Returns: number[] }
      has_labour_on_job_card: {
        Args: { p_job_card_id: string }
        Returns: boolean
      }
      invoice_accept_tds_problem: {
        Args: {
          p_invoice: Omit<
            Database["public"]["Tables"]["outsource_invoices"]["Row"],
            Database["public"]["Tables"]["outsource_invoices"]["ComputedFields"]
          >
        }
        Returns: string
      }
      invoice_advance_tds_problem: {
        Args: {
          p_invoice: Omit<
            Database["public"]["Tables"]["outsource_invoices"]["Row"],
            Database["public"]["Tables"]["outsource_invoices"]["ComputedFields"]
          >
        }
        Returns: string
      }
      invoice_bill_problem: {
        Args: {
          p_approved: number
          p_bill_amount: number
          p_invoice_value: number
          p_lines: Json
          p_round_off: number
        }
        Returns: string
      }
      invoice_lines_gst_breakdown: { Args: { p_lines: Json }; Returns: Json }
      invoice_lines_problem: {
        Args: { p_invoice_value: number; p_lines: Json; p_round_off: number }
        Returns: string
      }
      invoice_list_rows: {
        Args: { p_from: string; p_to: string }
        Returns: Json[]
      }
      invoice_submitted_day: {
        Args: {
          p_invoice: Omit<
            Database["public"]["Tables"]["outsource_invoices"]["Row"],
            Database["public"]["Tables"]["outsource_invoices"]["ComputedFields"]
          >
        }
        Returns: string
      }
      invoice_tds: {
        Args: {
          p_invoice: Omit<
            Database["public"]["Tables"]["outsource_invoices"]["Row"],
            Database["public"]["Tables"]["outsource_invoices"]["ComputedFields"]
          >
          p_live?: boolean
        }
        Returns: Json
      }
      is_finance: { Args: Record<PropertyKey, never>; Returns: boolean }
      is_issue_category_retired: {
        Args: { p_category: Database["public"]["Enums"]["issue_category"] }
        Returns: boolean
      }
      is_maintenance_exec: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      is_sla_tracked: { Args: { p_raised_at: string }; Returns: boolean }
      is_super_admin: { Args: Record<PropertyKey, never>; Returns: boolean }
      is_workshop_move_invoice: {
        Args: { p_purchase_number: number }
        Returns: boolean
      }
      issue_list_rows: {
        Args: { p_from: string; p_to: string }
        Returns: Json[]
      }
      job_card_invoice_company: {
        Args: { p_job_card_id: string }
        Returns: string
      }
      job_card_invoice_shares: {
        Args: { p_invoice_id: string }
        Returns: {
          amount: number
          from_lines: boolean
          issue_id: string
        }[]
      }
      job_card_list_rows: {
        Args: { p_from: string; p_to: string }
        Returns: Json[]
      }
      job_card_scrap_pending: {
        Args: {
          p_job_card: Omit<
            Database["public"]["Tables"]["job_cards"]["Row"],
            Database["public"]["Tables"]["job_cards"]["ComputedFields"]
          >
        }
        Returns: number
      }
      job_card_site_accessible_to_user: {
        Args: { p_job_card_id: string }
        Returns: boolean
      }
      job_card_stock_company: {
        Args: { p_job_card_id: string }
        Returns: string
      }
      job_card_value: {
        Args: {
          jc: Omit<
            Database["public"]["Tables"]["job_cards"]["Row"],
            Database["public"]["Tables"]["job_cards"]["ComputedFields"]
          >
        }
        Returns: number
      }
      job_card_value_basis: {
        Args: {
          jc: Omit<
            Database["public"]["Tables"]["job_cards"]["Row"],
            Database["public"]["Tables"]["job_cards"]["ComputedFields"]
          >
        }
        Returns: Json
      }
      job_card_value_basis_of: {
        Args: {
          p_job_card_id: string
          p_type: Database["public"]["Enums"]["work_type_enum"]
        }
        Returns: Json
      }
      labour_list_rows: {
        Args: { p_from: string; p_to: string }
        Returns: Json[]
      }
      labour_report_rows: {
        Args: { p_from: string; p_to: string }
        Returns: {
          attributed: boolean
          category: string
          completed_on: string
          description: string
          hours: number
          issue_id: string
          issue_number: string
          job_card_number: number
          labour_id: string
          site: string
          technician_employee_id: string
          technician_id: string
          technician_name: string
          technician_role: string
          vehicle_number: string
        }[]
      }
      ledger_bucket: {
        Args: { p_due: string; p_today: string }
        Returns: string
      }
      ledger_invoice_ref: { Args: { p_invoice_id: string }; Returns: string }
      ledger_item_ref: { Args: { p_id: string }; Returns: string }
      ledger_rupees: { Args: { p: number }; Returns: string }
      list_base_rows: {
        Args: { p_from: string; p_list: string; p_to: string }
        Returns: Json[]
      }
      list_ist_day_start_utc: { Args: { p_day: string }; Returns: string }
      list_like_pattern: { Args: { p_text: string }; Returns: string }
      list_query: { Args: { p_list: string; p_query: Json }; Returns: Json }
      list_row_passes: {
        Args: { p_filters: Json; p_row: Json; p_skip?: string }
        Returns: boolean
      }
      maintenance_cost_lines: {
        Args: { p_filters?: Json }
        Returns: {
          amount: number
          awaiting_finance: boolean
          batch_number: number
          category: string
          company: string
          cost_date: string
          hours: number
          hub: string
          job_card_id: string
          job_card_number: number
          job_card_odometer: number
          job_card_status: string
          job_card_type: string
          kind: string
          line_id: string
          part_code: number
          part_name: string
          price_missing: boolean
          quantity: number
          site: string
          split_count: number
          unit: string
          vehicle_number: string
          work_type: string
          work_type_other: string
        }[]
      }
      outsource_invoice_snapshot: {
        Args: { p_invoice_id: string }
        Returns: Json
      }
      outsource_invoice_type: {
        Args: {
          p_batch_service_id: string
          p_job_card_id: string
          p_purchase_kind: string
        }
        Returns: string
      }
      pan_normalize: { Args: { p_pan: string }; Returns: string }
      part_code:
        | {
            Args: {
              "": Database["public"]["Tables"]["scrap_excluded_parts"]["Row"]
            }
            Returns: {
              error: true
            } & "the function public.part_code with parameter or with a single unnamed json/jsonb parameter, but no matches were found in the schema cache"
          }
        | {
            Args: { "": Database["public"]["Tables"]["scrap_inventory"]["Row"] }
            Returns: {
              error: true
            } & "the function public.part_code with parameter or with a single unnamed json/jsonb parameter, but no matches were found in the schema cache"
          }
        | {
            Args: { "": Database["public"]["Tables"]["scrap_transfers"]["Row"] }
            Returns: {
              error: true
            } & "the function public.part_code with parameter or with a single unnamed json/jsonb parameter, but no matches were found in the schema cache"
          }
      part_cost_consumers: {
        Args: { p_company: string; p_part_id: string }
        Returns: {
          at_time: string
          consumer_id: string
          kind: string
          quantity: number
        }[]
      }
      part_cost_gap: {
        Args: { p_company: string; p_part_id: string }
        Returns: number
      }
      part_cost_lots: {
        Args: { p_company: string; p_part_id: string }
        Returns: {
          at_time: string
          kind: string
          lot_id: string
          quantity: number
          recorded_at: string
          rnk: number
          unit_cost: number
        }[]
      }
      part_label: {
        Args: { p_name: string; p_part_id: string }
        Returns: string
      }
      part_latest_cost_gst_rate: {
        Args: { p_part_id: string }
        Returns: number
      }
      part_latest_unit_cost: { Args: { p_part_id: string }; Returns: number }
      part_name_key: { Args: { p_name: string }; Returns: string }
      part_picture_actor_name: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      part_picture_assert_writer: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      part_picture_where: { Args: { p_where: string }; Returns: string }
      part_unused_lots: {
        Args: { p_part_id: string }
        Returns: {
          at_time: string
          company: string
          lot_id: string
          quantity_left: number
          recorded_at: string
          rnk: number
        }[]
      }
      payment_run_for: { Args: { p_date: string }; Returns: string }
      post_backfill_spare_transfers: {
        Args: { p_registration: string }
        Returns: number
      }
      preview_sla_changes: { Args: { p_change: Json }; Returns: Json }
      purchase_invoice_file_missing: {
        Args: { p_purchase_invoice_id: string }
        Returns: boolean
      }
      purchase_stock_source: {
        Args: {
          p_detail?: Json
          p_invoice_id: string
          p_item_id: string
          p_kind: string
        }
        Returns: Json
      }
      raise_batch_work: { Args: { p_batch_id: string }; Returns: undefined }
      rebuild_part_cost: {
        Args: { p_company: string; p_part_id: string }
        Returns: undefined
      }
      reconcile_advance_balance: {
        Args: { p_person: string; p_reconciliation: Json }
        Returns: string
      }
      reconcile_company_ledger: {
        Args: { p_company: string; p_reconciliation: Json }
        Returns: string
      }
      reconcile_supplier_balance: {
        Args: {
          p_as_of: string
          p_company: string
          p_confirmed_against: string
          p_confirmed_balance: number
          p_reason: string
          p_supplier_id: string
        }
        Returns: string
      }
      reconcile_tds_balance: {
        Args: { p_reconciliation: Json }
        Returns: string
      }
      record_advance_repayment: {
        Args: { p_payment: Json; p_person: string }
        Returns: string
      }
      record_refurbishment: {
        Args: { p_invoice: Json; p_lines: Json }
        Returns: string
      }
      record_scrap_disposal: {
        Args: { p_header: Json; p_items: Json }
        Returns: Json
      }
      record_scrap_writeoff: {
        Args: { p_header: Json; p_items: Json }
        Returns: Json
      }
      record_supplier_payment: {
        Args: { p_payment: Json; p_supplier_id: string }
        Returns: string
      }
      record_tds_payment: { Args: { p_payment: Json }; Returns: string }
      refresh_backfill_transfers: {
        Args: { p_company: string; p_part_id: string }
        Returns: undefined
      }
      refresh_overdue_slas: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      refresh_ticket_sla: { Args: { p_ticket_id: string }; Returns: undefined }
      release_batch_parts: { Args: { p_batch_id: string }; Returns: undefined }
      resubmit_outsource_invoice: {
        Args: { p_invoice_id: string; p_resubmission: Json }
        Returns: undefined
      }
      reverse_advance_adjustment: {
        Args: { p_adjustment_id: string; p_reason: string }
        Returns: undefined
      }
      reverse_company_ledger_adjustment: {
        Args: { p_adjustment_id: string; p_reason: string }
        Returns: undefined
      }
      reverse_ledger_adjustment: {
        Args: { p_adjustment_id: string; p_reason: string }
        Returns: undefined
      }
      reverse_tds_adjustment: {
        Args: { p_adjustment_id: string; p_reason: string }
        Returns: undefined
      }
      rls_labour_job_card_ids: {
        Args: Record<PropertyKey, never>
        Returns: string[]
      }
      rls_supervisor_site_names: {
        Args: Record<PropertyKey, never>
        Returns: string[]
      }
      save_batch_service_invoice: {
        Args: {
          p_batch: Json
          p_batch_id: string
          p_invoice: Json
          p_lines: Json
        }
        Returns: string
      }
      save_purchase_finance_invoice: {
        Args: { p_invoice: Json; p_invoice_id: string }
        Returns: undefined
      }
      save_purchase_invoice: {
        Args: { p_invoice: Json; p_invoice_id: string; p_items: Json }
        Returns: string
      }
      save_tds_rates: { Args: { p_change: Json }; Returns: undefined }
      scrap_status_words: { Args: { p_status: string }; Returns: string }
      seed_assert_staging: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      seed_get_fk_deps: {
        Args: Record<PropertyKey, never>
        Returns: {
          child_table: string
          parent_table: string
        }[]
      }
      seed_get_primary_keys: {
        Args: Record<PropertyKey, never>
        Returns: {
          column_name: string
          table_name: string
        }[]
      }
      seed_get_table_columns: {
        Args: Record<PropertyKey, never>
        Returns: {
          column_name: string
          table_name: string
        }[]
      }
      seed_insert_rows: {
        Args: { p_rows: Json; p_table: string }
        Returns: number
      }
      seed_truncate_public_tables: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      set_stock_audit_reasons: {
        Args: { p_audit_id: string; p_items: Json }
        Returns: undefined
      }
      set_stock_audit_split: {
        Args: { p_audit_id: string; p_change: Json }
        Returns: undefined
      }
      set_supplier_credit_days: {
        Args: { p_days: number; p_supplier_id: string }
        Returns: undefined
      }
      set_supplier_pan: {
        Args: { p_change: Json; p_supplier_id: string }
        Returns: undefined
      }
      set_supplier_tds_default: {
        Args: { p_change: Json; p_supplier_id: string }
        Returns: undefined
      }
      set_vehicle_company: {
        Args: { p_change: Json; p_vehicle_id: string }
        Returns: Json
      }
      sla_assert_change_allowed: {
        Args: { p_change: Json }
        Returns: undefined
      }
      sla_change_error: {
        Args: { p_code: string; p_message: string }
        Returns: undefined
      }
      sla_holiday_dates: { Args: Record<PropertyKey, never>; Returns: string[] }
      sla_holiday_effects: {
        Args: { p_holidays: string[] }
        Returns: {
          issue_id: string
          kind: string
          new_deadline: string
          new_status: Database["public"]["Enums"]["sla_status_enum"]
          old_deadline: string
          old_status: Database["public"]["Enums"]["sla_status_enum"]
          ticket_id: string
        }[]
      }
      sla_on_time_whatif: {
        Args: {
          p_acceptance_days: number
          p_holidays: string[]
          p_turnaround: Json
          p_weekly_offs: number[]
        }
        Returns: {
          as_is_adhered: number
          as_is_judged: number
          sla: string
          window_days: number
          would_be_adhered: number
          would_be_judged: number
        }[]
      }
      sla_ticket_facts: {
        Args: Record<PropertyKey, never>
        Returns: {
          acceptance_sla_end_date: string
          acceptance_sla_status: Database["public"]["Enums"]["sla_status_enum"]
          accepted_at: string
          final_sla_end_date: string
          finished_at: string
          issue_count: number
          overall_sla_status: Database["public"]["Enums"]["sla_status_enum"]
          raised_at: string
          sla_version_id: string
          ticket_id: string
          ticket_status: string
        }[]
      }
      sla_validate_change: { Args: { p_change: Json }; Returns: string[] }
      sla_verdict: {
        Args: { p_deadline: string; p_finished_at: string }
        Returns: Database["public"]["Enums"]["sla_status_enum"]
      }
      sla_version_at: { Args: { p_at: string }; Returns: string }
      spare_cost: {
        Args: {
          ip: Omit<
            Database["public"]["Tables"]["issue_parts"]["Row"],
            Database["public"]["Tables"]["issue_parts"]["ComputedFields"]
          >
        }
        Returns: number
      }
      spare_cost_amount: { Args: { p_issue_part_id: string }; Returns: number }
      spare_draw_quote: {
        Args: { p_from: string; p_issue_part_id: string }
        Returns: Json
      }
      spare_stock_source: {
        Args: {
          p_detail?: Json
          p_issue_id: string
          p_issue_part_id: string
          p_kind: string
        }
        Returns: Json
      }
      spare_transfer: {
        Args: {
          ip: Omit<
            Database["public"]["Tables"]["issue_parts"]["Row"],
            Database["public"]["Tables"]["issue_parts"]["ComputedFields"]
          >
        }
        Returns: Json
      }
      spare_transfer_quote: { Args: { p_issue_part_id: string }; Returns: Json }
      stamp_part_picture_purchase: {
        Args: { p_change: Json }
        Returns: undefined
      }
      start_stock_audit: {
        Args: { p_location_id: string; p_notes?: string }
        Returns: string
      }
      stock_audit_fill_split: {
        Args: {
          p_audit_id: string
          p_clear_all: boolean
          p_note: Json
          p_part_id: string
          p_total: number
        }
        Returns: undefined
      }
      stock_audit_item_last_price: {
        Args: {
          i: Omit<
            Database["public"]["Tables"]["stock_audit_items"]["Row"],
            Database["public"]["Tables"]["stock_audit_items"]["ComputedFields"]
          >
        }
        Returns: Json
      }
      stock_audit_write_split: {
        Args: {
          p_audit_id: string
          p_by_hand: boolean
          p_clear_all: boolean
          p_counts: Json
          p_note: Json
          p_part_id: string
        }
        Returns: undefined
      }
      stock_company_label: { Args: { p_company: string }; Returns: string }
      stock_company_short_label: {
        Args: { p_company: string }
        Returns: string
      }
      stock_movement_gaps: {
        Args: Record<PropertyKey, never>
        Returns: {
          company: string
          location_id: string
          part_id: string
          recorded: number
          stock: number
        }[]
      }
      submit_outsource_invoice_to_finance: {
        Args: { p_invoice_id: string }
        Returns: undefined
      }
      submit_stock_audit_counts: {
        Args: { p_audit_id: string; p_counts: Json }
        Returns: undefined
      }
      supplier_ledger_lines: {
        Args: Record<PropertyKey, never>
        Returns: {
          amount: number
          batch_number: number
          company: string
          counts: boolean
          detail: Json
          due_date: string
          entry_at: string
          invoice_id: string
          invoice_no: string
          job_card_number: number
          kind: string
          line_id: string
          seq: number
          supplier_id: string
        }[]
      }
      supplier_open_items: {
        Args: { p_today: string }
        Returns: {
          amount: number
          batch_number: number
          bucket: string
          company: string
          due_date: string
          entry_at: string
          invoice_no: string
          job_card_number: number
          kind: string
          line_id: string
          remaining: number
          run_date: string
          supplier_id: string
        }[]
      }
      supplier_pan_problem: {
        Args: { p_named: boolean; p_pan: string; p_supplier_id: string }
        Returns: Json
      }
      tds_due_date: { Args: { p_day: string }; Returns: string }
      tds_invoice_ref: {
        Args: {
          p_invoice: Omit<
            Database["public"]["Tables"]["outsource_invoices"]["Row"],
            Database["public"]["Tables"]["outsource_invoices"]["ComputedFields"]
          >
        }
        Returns: string
      }
      tds_ledger_lines: {
        Args: Record<PropertyKey, never>
        Returns: {
          amount: number
          company: string
          counts: boolean
          detail: Json
          due_date: string
          entry_at: string
          kind: string
          line_id: string
          seq: number
        }[]
      }
      tds_next_due: { Args: { p_today: string }; Returns: string }
      tds_open_items: {
        Args: { p_today: string }
        Returns: {
          amount: number
          bucket: string
          company: string
          detail: Json
          due_date: string
          entry_at: string
          kind: string
          line_id: string
          remaining: number
        }[]
      }
      tds_rupees_short: { Args: { p: number }; Returns: string }
      ticket_job_card_summary: { Args: { p_ticket_id: string }; Returns: Json }
      ticket_list_rows: {
        Args: { p_from: string; p_to: string }
        Returns: Json[]
      }
      transfer_stock: {
        Args: { p_from: string; p_items: Json; p_notes?: string; p_to: string }
        Returns: string
      }
      transfer_unit_cost: {
        Args: {
          s: Omit<
            Database["public"]["Tables"]["scrap_inventory"]["Row"],
            Database["public"]["Tables"]["scrap_inventory"]["ComputedFields"]
          >
        }
        Returns: number
      }
      unit_counted_whole: { Args: { p_unit: string }; Returns: boolean }
      update_audit_late_entries: {
        Args: { p_audit_id: string; p_change: Json }
        Returns: Json
      }
      user_names: {
        Args: { p_ids: string[] }
        Returns: {
          id: string
          name: string
        }[]
      }
      vehicle_company_at: {
        Args: { p_at: string; p_registration: string }
        Returns: string
      }
      vehicle_open_work: { Args: { p_registration: string }; Returns: string }
    }
    Enums: {
      issue_category:
        | "Mechanical"
        | "Electrical"
        | "Body"
        | "Tyre"
        | "GPS"
        | "Emission"
        | "Other"
      issue_severity: "Minor" | "Major"
      issue_status: "Open" | "Done" | "Blocked"
      job_card_status: "Open" | "Completed" | "Completed - Invoice Pending"
      outsource_part_disposition:
        | "returned_to_nvs"
        | "retained_by_vendor"
        | "retained_by_vendor_with_credit"
      rating_enum: "Good" | "Ok" | "Bad"
      scrap_exclusion_reason:
        | "consumable"
        | "destroyed_on_removal"
        | "retained_by_vendor"
        | "other"
      scrap_item_status:
        | "in_storage"
        | "sent_for_refurbishment"
        | "refurbished"
        | "sold"
        | "written_off"
        | "reversed"
      scrap_payment_mode: "cash" | "upi" | "bank_transfer" | "cheque" | "other"
      scrap_writeoff_reason:
        | "lost"
        | "damaged_unsaleable"
        | "hazmat_disposal"
        | "stocktake_adjustment"
        | "donated"
        | "other"
      sla_status_enum: "Pending" | "Adhered" | "Violated" | "NA"
      ticket_status_new:
        | "New"
        | "Accepted"
        | "Work In Progress"
        | "Resolved"
        | "Closed"
        | "Rejected"
      work_type_enum: "InHouse" | "Outsource"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      issue_category: [
        "Mechanical",
        "Electrical",
        "Body",
        "Tyre",
        "GPS",
        "Emission",
        "Other",
      ],
      issue_severity: ["Minor", "Major"],
      issue_status: ["Open", "Done", "Blocked"],
      job_card_status: ["Open", "Completed", "Completed - Invoice Pending"],
      outsource_part_disposition: [
        "returned_to_nvs",
        "retained_by_vendor",
        "retained_by_vendor_with_credit",
      ],
      rating_enum: ["Good", "Ok", "Bad"],
      scrap_exclusion_reason: [
        "consumable",
        "destroyed_on_removal",
        "retained_by_vendor",
        "other",
      ],
      scrap_item_status: [
        "in_storage",
        "sent_for_refurbishment",
        "refurbished",
        "sold",
        "written_off",
        "reversed",
      ],
      scrap_payment_mode: ["cash", "upi", "bank_transfer", "cheque", "other"],
      scrap_writeoff_reason: [
        "lost",
        "damaged_unsaleable",
        "hazmat_disposal",
        "stocktake_adjustment",
        "donated",
        "other",
      ],
      sla_status_enum: ["Pending", "Adhered", "Violated", "NA"],
      ticket_status_new: [
        "New",
        "Accepted",
        "Work In Progress",
        "Resolved",
        "Closed",
        "Rejected",
      ],
      work_type_enum: ["InHouse", "Outsource"],
    },
  },
} as const
